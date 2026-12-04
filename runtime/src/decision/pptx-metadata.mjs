import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import { crc32 } from 'node:zlib';
import { SaxesParser } from 'saxes';
import { RandomAccessReader, fromBufferPromise, fromRandomAccessReaderPromise } from 'yauzl';

export const MAX_PPTX_BYTES = 256 * 1024 * 1024;
const maxEntries = 8192;
const maxStructuralPartBytes = 512 * 1024;
const maxSlidePartBytes = 2 * 1024 * 1024;
const maxXmlBytes = 16 * 1024 * 1024;
const presentationNS = 'http://schemas.openxmlformats.org/presentationml/2006/main';
const drawingNS = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const officeRelNS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const packageNS = 'http://schemas.openxmlformats.org/package/2006';
const MAIN_CONTENT_TYPES = new Set([
  'application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml',
  'application/vnd.openxmlformats-officedocument.presentationml.template.main+xml',
  'application/vnd.openxmlformats-officedocument.presentationml.slideshow.main+xml'
]);

function requirePart(condition) {
  if (!condition) throw new Error('PPTX_METADATA_UNAVAILABLE');
}

class FileHandleRandomAccessReader extends RandomAccessReader {
  constructor(fileHandle) {
    super();
    this.fileHandle = fileHandle;
  }

  _readStreamForRange(start, end) {
    const fileHandle = this.fileHandle;
    let pos = start;
    return new Readable({
      async read(size) {
        const remaining = end - pos;
        if (remaining <= 0) {
          this.push(null);
          return;
        }
        const toRead = Math.min(remaining, Math.max(1, size || 65536));
        const buf = Buffer.allocUnsafe(toRead);
        try {
          const { bytesRead } = await fileHandle.read(buf, 0, toRead, pos);
          if (bytesRead <= 0) {
            this.push(null);
            return;
          }
          pos += bytesRead;
          this.push(bytesRead === buf.length ? buf : buf.subarray(0, bytesRead));
        } catch (error) {
          this.destroy(error);
        }
      }
    });
  }

  read(buffer, offset, length, position, callback) {
    if (length === 0) {
      setImmediate(() => callback(null, 0, buffer));
      return;
    }
    let total = 0;
    const step = () => {
      if (total >= length) {
        callback(null, total, buffer);
        return;
      }
      this.fileHandle.read(buffer, offset + total, length - total, position + total).then(
        ({ bytesRead }) => {
          if (bytesRead <= 0) {
            callback(null, total, buffer);
            return;
          }
          total += bytesRead;
          step();
        },
        (error) => callback(error)
      );
    };
    step();
  }
}

// Open a ZIP archive directly from an already-open FileHandle without closing
// the caller's handle or buffering embedded media into RAM.
export async function openZipFromFileHandle(fileHandle, size, { maxBytes = MAX_PPTX_BYTES } = {}) {
  requirePart(Number.isSafeInteger(size) && size > 0 && size <= maxBytes);
  const reader = new FileHandleRandomAccessReader(fileHandle);
  return fromRandomAccessReaderPromise(reader, size, { autoClose: false, strictFileNames: true });
}

// Read only the OPC parts that establish slide membership. Never resolve a
// relationship outside the package, expand a DTD, or unpack media to disk.
async function readPptxMetadataFromZip(zip, { includeSlideText = false, includeSourceLinks = false } = {}) {
  try {
    requirePart(zip.entryCount <= maxEntries);
    const entries = new Map();
    for await (const entry of zip.eachEntry()) {
      requirePart(!entries.has(entry.fileName) && entries.size < maxEntries);
      entries.set(entry.fileName, entry);
    }
    requirePart(entries.size === zip.entryCount);
    let xmlBytes = 0;
    async function visitPart(path, namespace, rootName, visit, onText, partByteLimit = maxStructuralPartBytes) {
      const entry = entries.get(path);
      requirePart(entry && entry.uncompressedSize <= partByteLimit);
      xmlBytes += entry.uncompressedSize;
      requirePart(xmlBytes <= maxXmlBytes);
      const parts = [];
      let size = 0;
      for await (const chunk of await zip.openReadStreamPromise(entry)) {
        size += chunk.length;
        requirePart(size <= entry.uncompressedSize);
        parts.push(chunk);
      }
      const data = Buffer.concat(parts, size);
      requirePart(size === entry.uncompressedSize && crc32(data) === entry.crc32);
      const parser = new SaxesParser({ xmlns: true });
      const stack = [];
      parser.on('doctype', () => requirePart(false));
      parser.on('opentag', tag => {
        requirePart(stack.length < 128);
        if (!stack.length) requirePart(tag.uri === namespace && tag.local === rootName);
        visit?.(tag, stack);
        stack.push(tag);
      });
      parser.on('closetag', () => stack.pop());
      if (onText) {
        parser.on('text', text => onText(text, stack.at(-1)));
        parser.on('cdata', text => onText(text, stack.at(-1)));
      }
      parser.write(new TextDecoder('utf-8', { fatal: true }).decode(data)).close();
    }
    let mainDocumentCount = 0;
    await visitPart('_rels/.rels', packageNS + '/relationships', 'Relationships', (tag, stack) => {
      if (stack.length !== 1 || tag.uri !== stack[0].uri || tag.local !== 'Relationship'
        || tag.attributes.Type?.value !== officeRelNS + '/officeDocument') return;
      requirePart(!tag.attributes.TargetMode || tag.attributes.TargetMode.value === 'Internal');
      requirePart(['ppt/presentation.xml', '/ppt/presentation.xml'].includes(tag.attributes.Target?.value));
      mainDocumentCount++;
    });
    requirePart(mainDocumentCount === 1);
    let mainContentType = false;
    await visitPart('[Content_Types].xml', packageNS + '/content-types', 'Types', (tag, stack) => {
      if (stack.length === 1 && tag.uri === stack[0].uri && tag.local === 'Override'
        && tag.attributes.PartName?.value === '/ppt/presentation.xml'
        && MAIN_CONTENT_TYPES.has(tag.attributes.ContentType?.value)) mainContentType = true;
    });
    requirePart(mainContentType);
    const targets = new Map();
    await visitPart('ppt/_rels/presentation.xml.rels', packageNS + '/relationships', 'Relationships', (tag, stack) => {
      if (stack.length !== 1 || tag.uri !== stack[0].uri || tag.local !== 'Relationship') return;
      const { Id, Type, Target, TargetMode } = tag.attributes;
      requirePart(Id?.value && !targets.has(Id.value));
      let part;
      if (Type?.value === officeRelNS + '/slide' && (!TargetMode || TargetMode.value === 'Internal')) {
        const target = Target?.value ?? '';
        part = target.startsWith('/') ? target.slice(1) : 'ppt/' + target;
      }
      targets.set(Id.value, part);
    });
    const slides = new Set();
    await visitPart('ppt/presentation.xml', presentationNS, 'presentation', (tag, stack) => {
      if (stack.length !== 2 || stack[1].uri !== presentationNS || stack[1].local !== 'sldIdLst'
        || tag.uri !== presentationNS || tag.local !== 'sldId') return;
      const id = Object.values(tag.attributes).find(attr => attr.uri === officeRelNS && attr.local === 'id');
      const part = targets.get(id?.value);
      requirePart(part && entries.has(part) && !slides.has(part));
      slides.add(part);
    });
    const excerpts = [];
    for (const slide of slides) {
      let excerpt = '';
      const excerptLimit = includeSourceLinks ? maxSlidePartBytes : 512;
      const referencedLinks = new Set();
      const collectLink = tag => {
        if (tag.uri !== drawingNS || tag.local !== 'hlinkClick') return;
        const id = Object.values(tag.attributes).find(attr => attr.uri === officeRelNS && attr.local === 'id');
        if (id) referencedLinks.add(id.value);
      };
      await visitPart(slide, presentationNS, 'sld', includeSourceLinks ? collectLink : undefined, includeSlideText ? (text, tag) => {
        if (tag?.uri !== drawingNS || tag.local !== 't' || excerpt.length >= excerptLimit) return;
        const run = text.trim().replace(/\s+/gu, ' ');
        if (run) excerpt += ((excerpt ? ' ' : '') + run).slice(0, excerptLimit - excerpt.length);
      } : undefined, maxSlidePartBytes);
      if (referencedLinks.size) {
        const separator = slide.lastIndexOf('/') + 1;
        const rels = slide.slice(0, separator) + '_rels/' + slide.slice(separator) + '.rels';
        if (entries.has(rels)) await visitPart(rels, packageNS + '/relationships', 'Relationships', (tag, stack) => {
          const { Id, Type, TargetMode, Target } = tag.attributes;
          if (stack.length === 1 && tag.uri === stack[0].uri && tag.local === 'Relationship' && referencedLinks.has(Id?.value)
            && Type?.value === officeRelNS + '/hyperlink' && TargetMode?.value === 'External' && Target?.value) excerpt += ' ' + Target.value;
        });
      }
      if (includeSlideText) excerpts.push(excerpt);
    }
    return { slideCount: slides.size, entryCount: entries.size, ...(includeSlideText ? { excerpts } : {}) };
  } finally {
    zip.close();
  }
}

export async function readPptxMetadata(bytes, options = {}) {
  requirePart(Buffer.isBuffer(bytes) && bytes.length > 0 && bytes.length <= MAX_PPTX_BYTES);
  const zip = await fromBufferPromise(bytes, { strictFileNames: true });
  return readPptxMetadataFromZip(zip, options);
}

export async function readPptxMetadataFromFileHandle(fileHandle, size, options = {}) {
  const zip = await openZipFromFileHandle(fileHandle, size, { maxBytes: MAX_PPTX_BYTES });
  return readPptxMetadataFromZip(zip, options);
}

export async function hashBuildArtifact(file, path, size, expectedDigest) {
  const hash = createHash('sha256');
  const isPptx = /\.(?:pptx|potx)$/iu.test(path);
  const hasRandomAccess = typeof file?.read === 'function';
  const bytes = isPptx && !hasRandomAccess && size <= MAX_PPTX_BYTES ? Buffer.alloc(size) : undefined;
  let offset = 0;
  for await (const chunk of file.createReadStream({ autoClose: false })) {
    hash.update(chunk);
    if (bytes && offset + chunk.length <= size) chunk.copy(bytes, offset);
    offset += chunk.length;
  }
  const sha256 = 'sha256:' + hash.digest('hex');
  if (isPptx && size > 0 && size <= MAX_PPTX_BYTES && size === offset && sha256 === expectedDigest) {
    try {
      const pptx = hasRandomAccess
        ? await readPptxMetadataFromFileHandle(file, size)
        : await readPptxMetadata(bytes);
      return { sha256, pptx };
    }
    catch { /* Unsupported or malformed packages still have an observed digest. */ }
  }
  return { sha256 };
}
