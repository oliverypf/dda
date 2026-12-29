import {
  superagentRouteLayerLabel,
  superagentTicketStatusLabel,
  SuperagentConfig,
  SuperagentDecisionRecord,
  SuperagentThreadRecord,
  SuperagentTicketRecord,
  SuperagentWatchdogEventRecord
} from '@dda/workbench-shared';

@Component
export struct SuperagentPanel {
  @Prop config: SuperagentConfig;
  @Prop tickets: SuperagentTicketRecord[] = [];
  @Prop threads: SuperagentThreadRecord[] = [];
  @Prop decisions: SuperagentDecisionRecord[] = [];
  @Prop watchdogEvents: SuperagentWatchdogEventRecord[] = [];
  @Prop notice: string = '';

  onSubmitTrigger: (text: string, threadKey: string, allowedPathsText: string) => void = () => {};
  onStopTicket: (ticketId: string) => void = () => {};
  onAdoptTicket: (ticketId: string) => void = () => {};
  onOpenThread: (threadId: string) => void = () => {};
  onRunWatchdog: () => void = () => {};
  onPollChannels: () => void = () => {};
  onRefresh: () => void = () => {};

  @State composerText: string = '';
  @State targetThreadKey: string = '';
  @State allowedPathsText: string = '.';

  private runningCount(): number {
    let count = 0;
    for (let i = 0; i < this.tickets.length; i += 1) {
      if (this.tickets[i].status === 'RUNNING') count += 1;
    }
    return count;
  }

  private reviewCount(): number {
    let count = 0;
    for (let i = 0; i < this.tickets.length; i += 1) {
      if (this.tickets[i].status === 'READY_FOR_REVIEW') count += 1;
    }
    return count;
  }

  build() {
    Scroll() {
      Column({ space: 12 }) {
        Row({ space: 8 }) {
          Column({ space: 2 }) {
            Text('超级智能体（SuperAgent）').fontSize(18).fontWeight(FontWeight.Bold).fontColor($r('app.color.wb_text'));
            Text('Router 统一对话 · Thread 直通订阅 · Mandate 并发沙箱 · Watchdog 巡检')
              .fontSize(12).fontColor($r('app.color.wb_muted'));
          }.layoutWeight(1).alignItems(HorizontalAlign.Start);
          Button('拉取外部', { type: ButtonType.Normal }).height(34).fontSize(13).borderRadius(6)
            .fontColor($r('app.color.wb_text')).backgroundColor($r('app.color.wb_canvas'))
            .border({ width: 1, color: $r('app.color.wb_border') })
            .onClick(() => this.onPollChannels());
          Button('巡检', { type: ButtonType.Normal }).height(34).fontSize(13).borderRadius(6)
            .fontColor($r('app.color.wb_text')).backgroundColor($r('app.color.wb_canvas'))
            .border({ width: 1, color: $r('app.color.wb_border') })
            .onClick(() => this.onRunWatchdog());
          Button('刷新', { type: ButtonType.Normal }).height(34).fontSize(13).borderRadius(6)
            .fontColor($r('app.color.wb_text')).backgroundColor($r('app.color.wb_canvas'))
            .border({ width: 1, color: $r('app.color.wb_border') })
            .onClick(() => this.onRefresh());
        }.width('100%');

        Row({ space: 8 }) {
          Text('活跃 Worker: ' + String(this.runningCount()) + ' / ' + String(this.config.maxConcurrentWorkers))
            .fontSize(13).fontColor($r('app.color.wb_text')).padding(8).borderRadius(6)
            .backgroundColor($r('app.color.wb_canvas')).border({ width: 1, color: $r('app.color.wb_border') });
          Text('待审成果: ' + String(this.reviewCount()))
            .fontSize(13).fontColor($r('app.color.wb_text')).padding(8).borderRadius(6)
            .backgroundColor($r('app.color.wb_canvas')).border({ width: 1, color: $r('app.color.wb_border') });
          Text('Watchdog 事件: ' + String(this.watchdogEvents.length))
            .fontSize(13).fontColor($r('app.color.wb_text')).padding(8).borderRadius(6)
            .backgroundColor($r('app.color.wb_canvas')).border({ width: 1, color: $r('app.color.wb_border') });
        }.width('100%');

        if (this.notice.length > 0) {
          Text(this.notice).fontSize(13).fontColor($r('app.color.wb_accent_text'))
            .width('100%').padding(8).borderRadius(6).backgroundColor($r('app.color.wb_selected'));
        }

        Column({ space: 8 }) {
          Text('统一 Router 投递').fontSize(14).fontWeight(FontWeight.Medium).fontColor($r('app.color.wb_text'));
          TextInput({ placeholder: '目标 Thread Key（留空新建独立话题并建立订阅）', text: this.targetThreadKey })
            .height(36).fontSize(13).onChange((val: string) => { this.targetThreadKey = val; });
          TextInput({ placeholder: 'Mandate 允许路径（逗号分隔，如 src, docs）', text: this.allowedPathsText })
            .height(36).fontSize(13).onChange((val: string) => { this.allowedPathsText = val; });
          TextArea({ placeholder: '输入任务或 /status /tickets /help /stop <id>', text: this.composerText })
            .height(72).fontSize(14).onChange((val: string) => { this.composerText = val; });
          Row() {
            Blank();
            Button('投递到 Router', { type: ButtonType.Normal }).height(36).fontSize(14).borderRadius(6)
              .fontColor(Color.White).backgroundColor($r('app.color.wb_blue'))
              .onClick(() => {
                const msg = this.composerText.trim();
                if (!msg) return;
                this.onSubmitTrigger(msg, this.targetThreadKey.trim(), this.allowedPathsText.trim());
                this.composerText = '';
              });
          }.width('100%');
        }.width('100%').padding(12).borderRadius(8)
          .backgroundColor($r('app.color.wb_canvas')).border({ width: 1, color: $r('app.color.wb_border') });

        Text('并发工单（' + String(this.tickets.length) + '）').fontSize(14).fontWeight(FontWeight.Medium).fontColor($r('app.color.wb_text')).width('100%');
        if (this.tickets.length === 0) {
          Text('暂无工单，可在上方投递任务启动并发 Worker。').fontSize(13).fontColor($r('app.color.wb_muted')).width('100%').padding(12);
        } else {
          ForEach(this.tickets, (t: SuperagentTicketRecord) => {
            Column({ space: 6 }) {
              Row({ space: 6 }) {
                Text(superagentTicketStatusLabel(t.status)).fontSize(12).fontColor($r('app.color.wb_accent_text'))
                  .padding({ left: 6, right: 6, top: 2, bottom: 2 }).borderRadius(4).backgroundColor($r('app.color.wb_selected'));
                Text(t.channelMeta ? t.channelMeta.channel : (t.threadKey.startsWith('wechat:') ? 'wechat' : (t.threadKey.startsWith('github:') ? 'github' : 'local')))
                  .fontSize(11).fontColor($r('app.color.wb_muted'));
                Text(t.title).fontSize(14).fontWeight(FontWeight.Medium).fontColor($r('app.color.wb_text'))
                  .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).layoutWeight(1);
                Text(t.ticketId).fontSize(11).fontColor($r('app.color.wb_muted'));
              }.width('100%');
              Text(t.routerNote || t.prompt).fontSize(12).fontColor($r('app.color.wb_secondary')).width('100%');
              Text('Mandate Paths: ' + t.mandate.allowedPaths.join(', ') + ' | ' + t.mandateDigest)
                .fontSize(11).fontColor($r('app.color.wb_muted')).width('100%');
              Row({ space: 8 }) {
                if (t.ddaThreadId.length > 0) {
                  Button('查看会话', { type: ButtonType.Normal }).height(30).fontSize(12).borderRadius(5)
                    .fontColor($r('app.color.wb_text')).backgroundColor(Color.Transparent)
                    .border({ width: 1, color: $r('app.color.wb_border') })
                    .onClick(() => this.onOpenThread(t.ddaThreadId));
                }
                if (t.status === 'OPEN' || t.status === 'RUNNING' || t.status === 'BLOCKED') {
                  Button('追问直通', { type: ButtonType.Normal }).height(30).fontSize(12).borderRadius(5)
                    .fontColor($r('app.color.wb_text')).backgroundColor(Color.Transparent)
                    .border({ width: 1, color: $r('app.color.wb_border') })
                    .onClick(() => { this.targetThreadKey = t.threadKey; });
                  Button('停止', { type: ButtonType.Normal }).height(30).fontSize(12).borderRadius(5)
                    .fontColor($r('app.color.wb_text')).backgroundColor(Color.Transparent)
                    .border({ width: 1, color: $r('app.color.wb_border') })
                    .onClick(() => this.onStopTicket(t.ticketId));
                }
                if (t.status === 'READY_FOR_REVIEW') {
                  Button('采纳', { type: ButtonType.Normal }).height(30).fontSize(12).borderRadius(5)
                    .fontColor(Color.White).backgroundColor($r('app.color.wb_blue'))
                    .onClick(() => this.onAdoptTicket(t.ticketId));
                }
              }.width('100%');
            }.width('100%').padding(10).borderRadius(8)
              .backgroundColor($r('app.color.wb_canvas')).border({ width: 1, color: $r('app.color.wb_border') });
          }, (t: SuperagentTicketRecord) => t.ticketId + ':' + t.status + ':' + String(t.updatedAtMs));
        }

        Text('近期路由决策').fontSize(14).fontWeight(FontWeight.Medium).fontColor($r('app.color.wb_text')).width('100%');
        ForEach(this.decisions.slice(0, 8), (d: SuperagentDecisionRecord) => {
          Text(superagentRouteLayerLabel(d.layer) + ' · ' + d.action + ' · ' + d.routerNote)
            .fontSize(12).fontColor($r('app.color.wb_secondary')).width('100%');
        }, (d: SuperagentDecisionRecord) => d.decisionId);
      }.width('100%').padding(16).alignItems(HorizontalAlign.Start);
    }.width('100%').height('100%');
  }
}
