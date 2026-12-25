import { common } from '@kit.AbilityKit';
import { fileIo as fs } from '@kit.CoreFileKit';
import { util } from '@kit.ArkTS';
import { BusinessError } from '@kit.BasicServicesKit';
import {
  BUILTIN_COUNCIL_PRESETS,
  CouncilCritiqueRecord,
  CouncilDefinition,
  CouncilProposalRecord,
  CouncilTranscriptRecord,
  validateCouncilDraft
} from '@dda/workbench-shared';
import { resolveDataRoot } from './LocalDataRoot';
import { publishText } from './LocalFileIO';

interface CouncilsFilePayload {
  schemaVersion: string;
  councils: CouncilDefinition[];
}

export type CouncilModelCaller = (systemPrompt: string, userPrompt: string) => Promise<string>;
export type CouncilProgressListener = (message: string) => void;

export class LocalCouncilStore {
  private readonly context: common.UIAbilityContext;
  private static writeQueue: Promise<void> = Promise.resolve();

  constructor(context: common.UIAbilityContext) {
    this.context = context;
  }

  private directory(): string {
    return resolveDataRoot(this.context);
  }

  private councilsFile(): string {
    return this.directory() + '/councils.json';
  }

  private transcriptDir(): string {
    return this.directory() + '/council-transcripts';
  }

  private transcriptFile(id: string): string {
    const safe = id.replace(/[^a-zA-Z0-9_-]/g, '');
    return this.transcriptDir() + '/' + safe + '.json';
  }

  async listUserCouncils(): Promise<CouncilDefinition[]> {
    await LocalCouncilStore.writeQueue;
    try {
      const raw = await fs.readText(this.councilsFile());
      const parsed = JSON.parse(raw) as CouncilsFilePayload;
      if (parsed && Array.isArray(parsed.councils)) {
        return parsed.councils;
      }
      return [];
    } catch (err) {
      if ((err as BusinessError).code === 13900002) {
        return [];
      }
      return [];
    }
  }

  async listAllCouncils(): Promise<CouncilDefinition[]> {
    const userList = await this.listUserCouncils();
    return BUILTIN_COUNCIL_PRESETS.slice().concat(userList);
  }

  async getCouncil(id: string): Promise<CouncilDefinition | undefined> {
    const needle = (id ?? '').trim().toLowerCase();
    const all = await this.listAllCouncils();
    return all.find((item: CouncilDefinition) => item.id.toLowerCase() === needle);
  }

  private saveUserCouncils(councils: CouncilDefinition[]): Promise<void> {
    const payload: CouncilsFilePayload = {
      schemaVersion: '1.0',
      councils: councils
    };
    const data = JSON.stringify(payload);
    const dir = this.directory();
    const target = this.councilsFile();
    const task = LocalCouncilStore.writeQueue.then(() => publishText(dir, target, data, true));
    LocalCouncilStore.writeQueue = task.catch(() => {});
    return task;
  }

  async createCouncil(input: CouncilDefinition): Promise<CouncilDefinition> {
    const cleanId = input.id.trim().toLowerCase();
    if (BUILTIN_COUNCIL_PRESETS.some((p: CouncilDefinition) => p.id === cleanId)) {
      throw new Error('不能覆盖内置专家团标识：' + cleanId);
    }
    const candidate: CouncilDefinition = {
      id: cleanId,
      name: input.name.trim(),
      description: (input.description ?? '').trim(),
      source: 'user',
      enabled: input.enabled !== false,
      matches: input.matches ? input.matches.slice(0, 12) : [],
      rounds: input.rounds === 1 ? 1 : 2,
      experts: input.experts.slice(0, 5),
      updatedAtMs: Date.now()
    };
    const check = validateCouncilDraft(candidate);
    if (!check.ok) {
      throw new Error(check.error ?? '专家团配置无效');
    }
    const existing = await this.listUserCouncils();
    if (existing.some((c: CouncilDefinition) => c.id === cleanId)) {
      throw new Error('专家团标识已存在：' + cleanId);
    }
    await this.saveUserCouncils([candidate].concat(existing));
    return candidate;
  }

  async updateCouncil(id: string, input: CouncilDefinition): Promise<CouncilDefinition> {
    const cleanId = id.trim().toLowerCase();
    const existing = await this.listUserCouncils();
    const idx = existing.findIndex((c: CouncilDefinition) => c.id === cleanId);
    if (idx < 0) {
      throw new Error('未找到自定义专家团：' + cleanId);
    }
    const updated: CouncilDefinition = {
      id: cleanId,
      name: input.name.trim(),
      description: (input.description ?? '').trim(),
      source: 'user',
      enabled: input.enabled !== false,
      matches: input.matches ? input.matches.slice(0, 12) : [],
      rounds: input.rounds === 1 ? 1 : 2,
      experts: input.experts.slice(0, 5),
      updatedAtMs: Date.now()
    };
    const check = validateCouncilDraft(updated);
    if (!check.ok) {
      throw new Error(check.error ?? '专家团配置无效');
    }
    existing[idx] = updated;
    await this.saveUserCouncils(existing);
    return updated;
  }

  async deleteCouncil(id: string): Promise<boolean> {
    const cleanId = id.trim().toLowerCase();
    const existing = await this.listUserCouncils();
    const filtered = existing.filter((c: CouncilDefinition) => c.id !== cleanId);
    if (filtered.length === existing.length) { return false; }
    await this.saveUserCouncils(filtered);
    return true;
  }

  private async ensureTranscriptDir(): Promise<void> {
    try {
      await fs.mkdir(this.transcriptDir());
    } catch (err) {
      const code = (err as BusinessError).code;
      if (code !== 13900015) {
        // Ignore if already exists; other errors will fail on write.
      }
    }
  }

  async saveTranscript(record: CouncilTranscriptRecord): Promise<void> {
    await this.ensureTranscriptDir();
    await publishText(this.transcriptDir(), this.transcriptFile(record.id), JSON.stringify(record), true);
  }

  async readTranscript(transcriptId: string): Promise<CouncilTranscriptRecord | undefined> {
    try {
      const raw = await fs.readText(this.transcriptFile(transcriptId));
      return JSON.parse(raw) as CouncilTranscriptRecord;
    } catch (_) {
      return undefined;
    }
  }

  async conveneCouncil(council: CouncilDefinition, topic: string, contextSummary: string,
    callModel: CouncilModelCaller, onProgress?: CouncilProgressListener): Promise<CouncilTranscriptRecord> {
    const transcriptId = 'council-' + util.generateRandomUUID().replace(/-/g, '').slice(0, 12);
    const proposals: CouncilProposalRecord[] = [];
    const critiques: CouncilCritiqueRecord[] = [];

    if (onProgress) {
      onProgress('已召集「' + council.name + '」（' + council.experts.length + ' 位专家，第 1 轮独立提案）');
    }
    for (let i = 0; i < council.experts.length; i += 1) {
      const expert = council.experts[i];
      const sysPrompt = 'You are ' + expert.name + ' (' + expert.role + ') in an expert review council. ' +
        'Perspective/lens: ' + expert.lens + ' Respond concisely in Chinese with concrete evidence, risks, and recommendation.';
      const usrPrompt = 'Topic:\n' + topic + (contextSummary ? '\n\nContext:\n' + contextSummary.slice(0, 4000) : '') +
        '\n\nProvide your independent Round 1 proposal.';
      const content = await callModel(sysPrompt, usrPrompt);
      proposals.push({
        expertId: expert.id,
        expertName: expert.name,
        role: expert.role,
        content: content.trim().slice(0, 3000)
      });
    }

    if (council.rounds >= 2) {
      if (onProgress) {
        onProgress('「' + council.name + '」进入第 2 轮交叉质疑');
      }
      const peerDigest = proposals.map((p: CouncilProposalRecord): string =>
        '[' + p.expertName + ']: ' + p.content.slice(0, 900)).join('\n\n');
      for (let i = 0; i < council.experts.length; i += 1) {
        const expert = council.experts[i];
        const sysPrompt = 'You are ' + expert.name + ' (' + expert.role + '). ' +
          'Critique blind spots and trade-offs in peer proposals concisely in Chinese. Focus on lens: ' + expert.lens;
        const usrPrompt = 'Topic:\n' + topic + '\n\nRound 1 proposals:\n' + peerDigest +
          '\n\nState what you agree with, what you challenge, and any condition required for sign-off.';
        const content = await callModel(sysPrompt, usrPrompt);
        critiques.push({
          expertId: expert.id,
          expertName: expert.name,
          content: content.trim().slice(0, 2000)
        });
      }
    }

    if (onProgress) {
      onProgress('「' + council.name + '」主席正在综合裁决');
    }
    const chairInput = 'Topic:\n' + topic + '\n\nRound 1 Proposals:\n' +
      proposals.map((p: CouncilProposalRecord): string => '## ' + p.expertName + '\n' + p.content).join('\n\n') +
      (critiques.length > 0 ? '\n\nRound 2 Cross-Critiques:\n' +
        critiques.map((c: CouncilCritiqueRecord): string => '## ' + c.expertName + '\n' + c.content).join('\n\n') : '');
    const verdict = await callModel(
      'You are the neutral Chair of the expert council. Synthesize proposals and critiques in Chinese into: ' +
      '1) Final conclusion status (CONSENSUS / RECOMMEND_WITH_CAVEATS / SPLIT_NEEDS_VERIFICATION), ' +
      '2) Key consensus & unresolved risks, 3) Actionable next steps.',
      chairInput
    );
    const outcome = verdict.indexOf('SPLIT_NEEDS_VERIFICATION') >= 0 ? 'SPLIT_NEEDS_VERIFICATION'
      : verdict.indexOf('RECOMMEND_WITH_CAVEATS') >= 0 ? 'RECOMMEND_WITH_CAVEATS' : 'CONSENSUS';
    const record: CouncilTranscriptRecord = {
      id: transcriptId,
      councilId: council.id,
      councilName: council.name,
      topic: topic.slice(0, 1000),
      rounds: council.rounds,
      outcome: outcome,
      proposals: proposals,
      critiques: critiques,
      verdict: verdict.trim().slice(0, 6000),
      createdAtMs: Date.now()
    };
    await this.saveTranscript(record);
    return record;
  }
}
