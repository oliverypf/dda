import { pasteboard } from '@kit.BasicServicesKit';
import { MarkdownBlock, parseMarkdownBlocks, splitInlineThinking } from '@dda/workbench-shared';

@Component
export struct RichMessageView {
  @Prop text: string = '';
  @Prop thinkingText: string = '';
  @Prop thinkingDurationMs: number = 0;
  @Prop isAssistant: boolean = true;
  @Prop showCopy: boolean = true;
  @Prop thinkingExpanded: boolean = false;
  @Prop isThinkingActive: boolean = false;
  onToggleThinking: () => void = () => {};
  @State private copied: boolean = false;
  private copyResetTimer: number = -1;

  aboutToDisappear(): void {
    if (this.copyResetTimer >= 0) {
      clearTimeout(this.copyResetTimer);
      this.copyResetTimer = -1;
    }
  }

  private copyMessageText(): void {
    try {
      const data = pasteboard.createData(pasteboard.MIMETYPE_TEXT_PLAIN, this.text);
      const board = pasteboard.getSystemPasteboard();
      board.setData(data).then(() => {
        this.copied = true;
        if (this.copyResetTimer >= 0) { clearTimeout(this.copyResetTimer); }
        this.copyResetTimer = setTimeout(() => { this.copied = false; }, 1500);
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

  @Builder
  private renderBlock(block: MarkdownBlock) {
    if (block.kind === 'heading') {
      Text(block.text)
        .fontSize(block.level === 1 ? 18 : block.level === 2 ? 16 : block.level === 3 ? 14 : 13)
        .fontWeight(FontWeight.Bold)
        .fontColor($r('app.color.wb_text'))
        .lineHeight(block.level === 1 ? 26 : 22)
        .copyOption(CopyOptions.LocalDevice)
        .margin({ top: 4, bottom: 2 });
    } else if (block.kind === 'code') {
      Column({ space: 4 }) {
        if (block.language) {
          Text(block.language).fontSize(10).fontFamily('monospace').fontColor($r('app.color.wb_muted'));
        }
        Scroll() {
          Text(block.text)
            .fontSize(12)
            .fontFamily('monospace')
            .lineHeight(18)
            .fontColor($r('app.color.wb_text'))
            .copyOption(CopyOptions.LocalDevice);
        }.width('100%').scrollable(ScrollDirection.Horizontal).scrollBar(BarState.Auto);
      }.width('100%').alignItems(HorizontalAlign.Start).padding(10)
        .backgroundColor($r('app.color.wb_surface'))
        .border({ width: 1, color: $r('app.color.wb_soft_border'), radius: 6 });
    } else if (block.kind === 'quote') {
      Text(block.text)
        .fontSize(13)
        .lineHeight(20)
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
                  .fontSize(12)
                  .fontWeight(rowIndex === 0 ? FontWeight.Medium : FontWeight.Normal)
                  .fontColor($r('app.color.wb_text'))
                  .constraintSize({ minWidth: 80, maxWidth: 220 })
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
        .fontSize(13)
        .lineHeight(22)
        .fontColor($r('app.color.wb_text'))
        .copyOption(CopyOptions.LocalDevice)
        .padding({ left: 4 });
    } else {
      Text(block.text)
        .fontSize(13)
        .lineHeight(22)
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
              .fontSize(11)
              .fontWeight(FontWeight.Medium)
              .fontColor($r('app.color.wb_secondary'))
              .layoutWeight(1);
            Text(this.thinkingExpanded ? '收起' : '展开')
              .fontSize(11)
              .fontColor($r('app.color.wb_accent_text'));
          }.width('100%').onClick(() => { this.onToggleThinking(); });
          if (this.thinkingExpanded) {
            Text(this.resolvedThinking())
              .fontSize(12)
              .lineHeight(18)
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
          .fontSize(13)
          .lineHeight(22)
          .fontColor($r('app.color.wb_text'))
          .copyOption(CopyOptions.LocalDevice);
      }
      if (this.showCopy && this.text.trim().length > 0) {
        Row() {
          Button(this.copied ? '已复制' : '复制', { type: ButtonType.Normal })
            .height(24)
            .fontSize(11)
            .padding({ left: 8, right: 8 })
            .borderRadius(4)
            .fontColor(this.copied ? $r('app.color.wb_green') : $r('app.color.wb_muted'))
            .backgroundColor(Color.Transparent)
            .border({ width: 1, color: $r('app.color.wb_soft_border') })
            .onClick(() => this.copyMessageText());
        }.width('100%').justifyContent(FlexAlign.End);
      }
    }.width('100%').alignItems(HorizontalAlign.Start);
  }
}
