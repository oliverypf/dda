import { pasteboard } from '@kit.BasicServicesKit';
import {
  DeliverableArtifact,
  DiagnosisReportShortcuts,
  extractDiagnosisReportShortcuts,
  MarkdownBlock,
  parseMarkdownBlocks,
  splitInlineThinking,
  WebSourceEntry
} from '@dda/workbench-shared';

@Component
export struct RichMessageView {
  @Prop text: string = '';
  @Prop thinkingText: string = '';
  @Prop thinkingDurationMs: number = 0;
  @Prop isAssistant: boolean = true;
  @Prop showCopy: boolean = true;
  @Prop thinkingExpanded: boolean = false;
  @Prop isThinkingActive: boolean = false;
  @Prop webSources: WebSourceEntry[] = [];
  @Prop deliverables: DeliverableArtifact[] = [];
  @Prop modelLabel: string = '';
  @Prop canRegenerate: boolean = false;
  onToggleThinking: () => void = () => {};
  onRegenerate: () => void = () => {};
  onPreviewDeliverable: (path: string) => void = () => {};
  onCreateFixTask: (reportMarkdown: string) => void = () => {};
  @State private copiedLabel: string = '';
  @State private sourcesExpanded: boolean = false;
  private copyResetTimer: number = -1;

  aboutToDisappear(): void {
    if (this.copyResetTimer >= 0) {
      clearTimeout(this.copyResetTimer);
      this.copyResetTimer = -1;
    }
  }

  private copyPlainText(content: string, label: string): void {
    try {
      const data = pasteboard.createData(pasteboard.MIMETYPE_TEXT_PLAIN, content);
      const board = pasteboard.getSystemPasteboard();
      board.setData(data).then(() => {
        this.copiedLabel = label;
        if (this.copyResetTimer >= 0) { clearTimeout(this.copyResetTimer); }
        this.copyResetTimer = setTimeout(() => { this.copiedLabel = ''; }, 1600);
      }).catch(() => {});
    } catch (_) {
      // Ignore if pasteboard is unavailable in host fixture.
    }
  }

  private resolvedThinking(): string {
    const parsed = splitInlineThinking(this.text);
    const parts: string[] = [];
    if (this.thinkingText.trim()) { parts.push(this.thinkingText.trim()); }
    if (parsed.thinking) { parts.push(parsed.thinking); }
    return parts.join('\n\n');
  }

  private resolvedVisibleText(): string {
    return splitInlineThinking(this.text).visible;
  }

  private thinkingHeader(): string {
    const parsed = splitInlineThinking(this.text);
    if (this.isThinkingActive || parsed.inThinking) { return '思考过程…'; }
    if (this.thinkingDurationMs >= 1000) {
      return '已思考过程（' + Math.round(this.thinkingDurationMs / 1000) + ' 秒）';
    }
    return '已思考过程';
  }

  private diagnosisShortcuts(): DiagnosisReportShortcuts | undefined {
    if (!this.isAssistant) { return undefined; }
    return extractDiagnosisReportShortcuts(this.resolvedVisibleText());
  }

  private sourceKindLabel(kind: string): string {
    if (kind === 'cited') { return '已引用'; }
    if (kind === 'fetched') { return '已读取'; }
    return '搜索发现';
  }

  @Builder
  private renderBlock(block: MarkdownBlock) {
    if (block.kind === 'heading') {
      Text(block.text)
        .fontSize(block.level === 1 ? 22 : block.level === 2 ? 19 : block.level === 3 ? 17 : 16)
        .fontWeight(FontWeight.Bold)
        .fontColor($r('app.color.wb_text'))
        .lineHeight(block.level === 1 ? 30 : block.level === 2 ? 27 : 25)
        .copyOption(CopyOptions.LocalDevice)
        .margin({ top: 4, bottom: 2 });
    } else if (block.kind === 'code') {
      Column({ space: 4 }) {
        if (block.language) {
          Text(block.language).fontSize(12).fontFamily('monospace').fontColor($r('app.color.wb_muted'));
        }
        Scroll() {
          Text(block.text)
            .fontSize(14)
            .fontFamily('monospace')
            .lineHeight(22)
            .fontColor($r('app.color.wb_text'))
            .copyOption(CopyOptions.LocalDevice);
        }.width('100%').scrollable(ScrollDirection.Horizontal).scrollBar(BarState.Auto);
      }.width('100%').alignItems(HorizontalAlign.Start).padding(10)
        .backgroundColor($r('app.color.wb_surface'))
        .border({ width: 1, color: $r('app.color.wb_soft_border'), radius: 6 });
    } else if (block.kind === 'quote') {
      Text(block.text)
        .fontSize(15)
        .lineHeight(24)
        .fontColor($r('app.color.wb_secondary'))
        .copyOption(CopyOptions.LocalDevice)
        .padding({ left: 10, top: 4, bottom: 4 })
        .border({ width: { left: 3 }, color: $r('app.color.wb_blue') });
    } else if (block.kind === 'hr') {
      Divider().color($r('app.color.wb_border')).margin({ top: 4, bottom: 4 });
    } else if (block.kind === 'table' && block.rows && block.rows.length > 0) {
      Scroll() {
        Column({ space: 0 }) {
          ForEach(block.rows, (row: string[], rowIndex: number) => {
            Row({ space: 8 }) {
              ForEach(row, (cell: string, colIndex: number) => {
                Text(cell)
                  .fontSize(14)
                  .fontWeight(rowIndex === 0 ? FontWeight.Medium : FontWeight.Normal)
                  .fontColor($r('app.color.wb_text'))
                  .constraintSize({ minWidth: 88, maxWidth: 260 })
                  .padding({ top: 5, bottom: 5, left: 6, right: 6 })
                  .copyOption(CopyOptions.LocalDevice);
              }, (_cell: string, colIndex: number) => rowIndex + '-' + colIndex);
            }.backgroundColor(rowIndex === 0 ? $r('app.color.wb_hover') : $r('app.color.wb_surface'))
              .border({ width: { bottom: 1 }, color: $r('app.color.wb_soft_border') });
          }, (_row: string[], rowIndex: number) => 'row-' + rowIndex);
        }.border({ width: 1, color: $r('app.color.wb_border'), radius: 6 });
      }.width('100%').scrollable(ScrollDirection.Horizontal).scrollBar(BarState.Auto);
    } else if (block.kind === 'list') {
      Text(block.text)
        .fontSize(16)
        .lineHeight(26)
        .fontColor($r('app.color.wb_text'))
        .copyOption(CopyOptions.LocalDevice)
        .padding({ left: 4 });
    } else {
      Text(block.text)
        .fontSize(16)
        .lineHeight(26)
        .fontColor($r('app.color.wb_text'))
        .copyOption(CopyOptions.LocalDevice);
    }
  }

  build() {
    Column({ space: 6 }) {
      if (this.isAssistant && this.resolvedThinking().length > 0) {
        Column({ space: 6 }) {
          Row({ space: 6 }) {
            Text(this.thinkingHeader())
              .fontSize(13)
              .fontWeight(FontWeight.Medium)
              .fontColor($r('app.color.wb_secondary'))
              .layoutWeight(1);
            Text(this.thinkingExpanded ? '收起' : '展开')
              .fontSize(13)
              .fontColor($r('app.color.wb_accent_text'));
          }.width('100%').onClick(() => { this.onToggleThinking(); });
          if (this.thinkingExpanded) {
            Text(this.resolvedThinking())
              .fontSize(14)
              .lineHeight(22)
              .fontColor($r('app.color.wb_secondary'))
              .copyOption(CopyOptions.LocalDevice);
          }
        }.width('100%').alignItems(HorizontalAlign.Start).padding(8)
          .backgroundColor($r('app.color.wb_surface'))
          .border({ width: 1, color: $r('app.color.wb_soft_border'), radius: 6 });
      }
      if (this.isAssistant) {
        ForEach(parseMarkdownBlocks(this.resolvedVisibleText()), (block: MarkdownBlock) => {
          this.renderBlock(block);
        }, (block: MarkdownBlock) => block.id);
      } else {
        Text(this.text)
          .fontSize(16)
          .lineHeight(26)
          .fontColor($r('app.color.wb_text'))
          .copyOption(CopyOptions.LocalDevice);
      }

      if (this.isAssistant && this.webSources.length > 0) {
        Column({ space: 6 }) {
          Row({ space: 6 }) {
            Text(String(this.webSources.length) + ' 个网络来源')
              .fontSize(13).fontWeight(FontWeight.Medium).fontColor($r('app.color.wb_accent_text')).layoutWeight(1);
            Text(this.sourcesExpanded ? '收起' : '展开')
              .fontSize(13).fontColor($r('app.color.wb_muted'));
          }.width('100%').onClick(() => { this.sourcesExpanded = !this.sourcesExpanded; });
          if (this.sourcesExpanded) {
            ForEach(this.webSources, (src: WebSourceEntry) => {
              Row({ space: 6 }) {
                Text(this.sourceKindLabel(src.kind))
                  .fontSize(12).padding({ left: 5, right: 5, top: 2, bottom: 2 }).borderRadius(4)
                  .fontColor(src.kind === 'cited' ? $r('app.color.wb_accent_text') : $r('app.color.wb_secondary'))
                  .backgroundColor(src.kind === 'cited' ? $r('app.color.wb_selected') : $r('app.color.wb_canvas'));
                Column({ space: 1 }) {
                  Text(src.title).fontSize(13).fontColor($r('app.color.wb_text'))
                    .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis });
                  Text(src.host).fontSize(12).fontColor($r('app.color.wb_muted'))
                    .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis });
                }.alignItems(HorizontalAlign.Start).layoutWeight(1);
                Button('复制链接', { type: ButtonType.Normal }).height(26).fontSize(12).borderRadius(4)
                  .padding({ left: 6, right: 6 }).fontColor($r('app.color.wb_secondary'))
                  .backgroundColor($r('app.color.wb_canvas')).border({ width: 1, color: $r('app.color.wb_soft_border') })
                  .onClick(() => this.copyPlainText(src.url, '已复制链接'));
              }.width('100%');
            }, (src: WebSourceEntry) => src.url);
          }
        }.width('100%').alignItems(HorizontalAlign.Start).padding(8)
          .backgroundColor($r('app.color.wb_surface'))
          .border({ width: 1, color: $r('app.color.wb_soft_border'), radius: 6 });
      }

      if (this.isAssistant && this.deliverables.length > 0) {
        Flex({ wrap: FlexWrap.Wrap }) {
          ForEach(this.deliverables, (item: DeliverableArtifact) => {
            Row({ space: 4 }) {
              Text(item.label).fontSize(13).fontFamily('monospace').fontColor($r('app.color.wb_text'));
              Button('预览', { type: ButtonType.Normal }).height(26).fontSize(12).borderRadius(4)
                .padding({ left: 6, right: 6 }).fontColor($r('app.color.wb_accent_text'))
                .backgroundColor($r('app.color.wb_selected'))
                .onClick(() => this.onPreviewDeliverable(item.path));
              Button('路径', { type: ButtonType.Normal }).height(26).fontSize(12).borderRadius(4)
                .padding({ left: 6, right: 6 }).fontColor($r('app.color.wb_muted'))
                .backgroundColor($r('app.color.wb_canvas'))
                .onClick(() => this.copyPlainText(item.path, '已复制路径'));
            }.padding({ left: 8, right: 6, top: 4, bottom: 4 }).margin({ right: 6, bottom: 4 })
              .backgroundColor($r('app.color.wb_surface'))
              .border({ width: 1, color: $r('app.color.wb_border'), radius: 6 });
          }, (item: DeliverableArtifact) => item.path);
        }.width('100%');
      }

      if (this.diagnosisShortcuts()) {
        Flex({ wrap: FlexWrap.Wrap }) {
          Button('复制脱敏报告', { type: ButtonType.Normal }).height(30).fontSize(13).borderRadius(5)
            .padding({ left: 8, right: 8 }).margin({ right: 6, bottom: 4 })
            .fontColor($r('app.color.wb_text')).backgroundColor($r('app.color.wb_surface'))
            .border({ width: 1, color: $r('app.color.wb_border') })
            .onClick(() => this.copyPlainText(this.resolvedVisibleText(), '已复制报告'));
          if (this.diagnosisShortcuts()!.conclusion) {
            Button('复制手打定位', { type: ButtonType.Normal }).height(30).fontSize(13).borderRadius(5)
              .padding({ left: 8, right: 8 }).margin({ right: 6, bottom: 4 })
              .fontColor($r('app.color.wb_text')).backgroundColor($r('app.color.wb_surface'))
              .border({ width: 1, color: $r('app.color.wb_border') })
              .onClick(() => this.copyPlainText(this.diagnosisShortcuts()!.conclusion, '已复制定位'));
          }
          if (this.diagnosisShortcuts()!.rsiImprovement) {
            Button('复制手打 RSI', { type: ButtonType.Normal }).height(30).fontSize(13).borderRadius(5)
              .padding({ left: 8, right: 8 }).margin({ right: 6, bottom: 4 })
              .fontColor($r('app.color.wb_text')).backgroundColor($r('app.color.wb_surface'))
              .border({ width: 1, color: $r('app.color.wb_border') })
              .onClick(() => this.copyPlainText(this.diagnosisShortcuts()!.rsiImprovement, '已复制 RSI'));
          }
          if (this.diagnosisShortcuts()!.isCodeFixable) {
            Button('新建修复任务', { type: ButtonType.Normal }).height(30).fontSize(13).borderRadius(5)
              .padding({ left: 8, right: 8 }).margin({ right: 6, bottom: 4 })
              .fontColor(Color.White).backgroundColor($r('app.color.wb_blue'))
              .onClick(() => this.onCreateFixTask(this.resolvedVisibleText()));
          }
        }.width('100%');
      }

      if (this.showCopy && this.text.trim().length > 0) {
        Row({ space: 8 }) {
          if (this.isAssistant && this.modelLabel) {
            Text(this.modelLabel).fontSize(12).fontFamily('monospace').fontColor($r('app.color.wb_muted'));
          }
          Blank();
          if (this.copiedLabel) {
            Text(this.copiedLabel).fontSize(12).fontColor($r('app.color.wb_green'));
          }
          if (this.isAssistant && this.canRegenerate) {
            Button('重新生成', { type: ButtonType.Normal })
              .height(28).fontSize(13).padding({ left: 8, right: 8 }).borderRadius(4)
              .fontColor($r('app.color.wb_secondary')).backgroundColor(Color.Transparent)
              .border({ width: 1, color: $r('app.color.wb_soft_border') })
              .onClick(() => this.onRegenerate());
          }
          Button(this.copiedLabel === '已复制' ? '已复制' : '复制', { type: ButtonType.Normal })
            .height(28)
            .fontSize(13)
            .padding({ left: 8, right: 8 })
            .borderRadius(4)
            .fontColor(this.copiedLabel === '已复制' ? $r('app.color.wb_green') : $r('app.color.wb_muted'))
            .backgroundColor(Color.Transparent)
            .border({ width: 1, color: $r('app.color.wb_soft_border') })
            .onClick(() => this.copyPlainText(this.text, '已复制'));
        }.width('100%').alignItems(VerticalAlign.Center);
      }
    }.width('100%').alignItems(HorizontalAlign.Start);
  }
}
