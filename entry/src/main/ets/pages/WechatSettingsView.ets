import { WechatRecentMessageRecord } from '@dda/workbench-shared';
import {
  WechatConfigPatch,
  WechatLocalState,
  WechatQrPollResult,
  WechatQrStartResult
} from '../services/LocalWechat';

@Component
export struct WechatSettingsView {
  @Prop wechatState: WechatLocalState | undefined = undefined;
  onStartQr: () => Promise<WechatQrStartResult> = async () => ({
    ok: false, qrcode: '', qrcodeImgContent: '', error: '未就绪'
  });
  onPollQr: (qrcode: string) => Promise<WechatQrPollResult> = async () => ({
    ok: false, status: 'wait', error: '未就绪'
  });
  onUpdateConfig: (patch: WechatConfigPatch) => Promise<void> = async () => {};
  onLogout: () => Promise<void> = async () => {};

  @State private configOpen: boolean = false;
  @State private qrActive: boolean = false;
  @State private qrToken: string = '';
  @State private qrImgContent: string = '';
  @State private qrStatus: string = 'idle';
  @State private statusMsg: string = '';
  @State private errorMsg: string = '';
  @State private editAllowedUsers: string = '';
  @State private editBaseUrl: string = 'https://ilinkai.weixin.qq.com';
  private qrPollTimer: number = -1;

  aboutToAppear(): void {
    if (this.wechatState) {
      this.editAllowedUsers = this.wechatState.allowedUsers.join(', ');
      this.editBaseUrl = this.wechatState.baseUrl || 'https://ilinkai.weixin.qq.com';
    }
  }

  aboutToDisappear(): void {
    this.stopQrPoll();
  }

  private stopQrPoll(): void {
    if (this.qrPollTimer >= 0) {
      clearInterval(this.qrPollTimer);
      this.qrPollTimer = -1;
    }
  }

  private async startBind(): Promise<void> {
    this.stopQrPoll();
    this.errorMsg = '';
    this.statusMsg = '正在获取微信绑定二维码…';
    const res = await this.onStartQr();
    if (!res.ok || !res.qrcode || !res.qrcodeImgContent) {
      this.errorMsg = res.error ?? '获取二维码失败';
      this.statusMsg = '';
      return;
    }
    this.qrToken = res.qrcode;
    this.qrImgContent = res.qrcodeImgContent;
    this.qrStatus = 'wait';
    this.qrActive = true;
    this.statusMsg = '请使用手机微信扫码并确认绑定';
    let inFlight = false;
    this.qrPollTimer = setInterval(() => {
      if (!this.qrActive || !this.qrToken || inFlight) { return; }
      inFlight = true;
      this.onPollQr(this.qrToken).then((polled: WechatQrPollResult) => {
        if (!this.qrActive) { return; }
        if (polled.status === 'scaned') {
          this.qrStatus = 'scaned';
          this.statusMsg = '已扫码，请在手机微信上点击确认…';
        } else if (polled.status === 'expired') {
          this.qrStatus = 'expired';
          this.stopQrPoll();
          this.errorMsg = '二维码已过期，请重新点击绑定';
        } else if (polled.status === 'confirmed') {
          this.stopQrPoll();
          this.qrActive = false;
          this.qrToken = '';
          this.qrImgContent = '';
          this.qrStatus = 'confirmed';
          this.statusMsg = '微信绑定成功，已启用双向对话监听与主动推送工具。';
        }
      }).catch(() => {}).finally(() => { inFlight = false; });
    }, 2000);
  }

  private async savePolicy(): Promise<void> {
    this.errorMsg = '';
    const rawParts = this.editAllowedUsers.split(',');
    const allowed: string[] = [];
    for (let i = 0; i < rawParts.length; i += 1) {
      const clean = rawParts[i].trim();
      if (clean) { allowed.push(clean); }
    }
    try {
      await this.onUpdateConfig({
        allowedUsers: allowed,
        baseUrl: this.editBaseUrl.trim() || 'https://ilinkai.weixin.qq.com'
      });
      this.statusMsg = '微信路由与白名单策略已保存。';
    } catch (err) {
      this.errorMsg = (err as Error).message ?? '保存失败';
    }
  }

  private stateBadgeText(): string {
    if (!this.wechatState) { return '未绑定'; }
    if (this.wechatState.tokenExpired) { return '登录已过期'; }
    if (this.wechatState.hasToken && (this.wechatState.ownerUserId || this.wechatState.botId)) {
      return this.wechatState.enabled ? '已绑定 · 监听中' : '已绑定 · 已暂停';
    }
    return '未绑定';
  }

  build() {
    Column({ space: 8 }) {
      Row({ space: 6 }) {
        Text('个人微信 Bot (iLink)').fontSize(15).fontWeight(FontWeight.Medium).fontColor($r('app.color.wb_text')).layoutWeight(1);
        Text(this.stateBadgeText()).fontSize(12).fontColor($r('app.color.wb_accent_text'));
      }.width('100%');

      Text(this.wechatState?.hasToken
        ? ('账号：' + (this.wechatState.ownerUserId || '-') + ' · 支持双向对话与 connector_call(wechat)')
        : '腾讯官方 iLink Bot 协议扫码直连本机 DDA，无需公网服务器；支持双向对话与审批后的主动消息推送。')
        .fontSize(12).fontColor($r('app.color.wb_muted'));

      if (this.errorMsg) {
        Text(this.errorMsg).fontSize(12).fontColor($r('app.color.wb_red'));
      }
      if (this.statusMsg) {
        Text(this.statusMsg).fontSize(12).fontColor($r('app.color.wb_accent_text'));
      }

      Flex({ wrap: FlexWrap.Wrap }) {
        Button(this.wechatState?.hasToken ? '重新扫码' : '扫码绑定微信', { type: ButtonType.Normal })
          .height(32).fontSize(13).borderRadius(6).padding({ left: 10, right: 10 }).margin({ right: 6, bottom: 4 })
          .fontColor(Color.White).backgroundColor($r('app.color.wb_blue'))
          .onClick(() => { this.startBind(); });
        if (this.wechatState?.hasToken) {
          Button(this.wechatState.enabled ? '暂停监听' : '启用监听', { type: ButtonType.Normal })
            .height(32).fontSize(13).borderRadius(6).padding({ left: 10, right: 10 }).margin({ right: 6, bottom: 4 })
            .fontColor($r('app.color.wb_text')).backgroundColor($r('app.color.wb_surface'))
            .border({ width: 1, color: $r('app.color.wb_border') })
            .onClick(() => {
              this.onUpdateConfig({ enabled: !(this.wechatState?.enabled ?? false) });
            });
        }
        Button(this.configOpen ? '收起策略' : '策略与记录', { type: ButtonType.Normal })
          .height(32).fontSize(13).borderRadius(6).padding({ left: 10, right: 10 }).margin({ right: 6, bottom: 4 })
          .fontColor($r('app.color.wb_text')).backgroundColor($r('app.color.wb_surface'))
          .border({ width: 1, color: $r('app.color.wb_border') })
          .onClick(() => { this.configOpen = !this.configOpen; });
        if (this.wechatState?.hasToken) {
          Button('解绑', { type: ButtonType.Normal })
            .height(32).fontSize(13).borderRadius(6).padding({ left: 10, right: 10 }).margin({ bottom: 4 })
            .fontColor($r('app.color.wb_red')).backgroundColor($r('app.color.wb_surface'))
            .border({ width: 1, color: $r('app.color.wb_border') })
            .onClick(() => {
              this.stopQrPoll();
              this.qrActive = false;
              this.onLogout();
            });
        }
      }.width('100%');

      if (this.qrActive && this.qrImgContent) {
        Column({ space: 8 }) {
          QRCode(this.qrImgContent)
            .width(180)
            .height(180)
            .backgroundColor(Color.White)
            .padding(10)
            .borderRadius(8);
          Text(this.qrStatus === 'scaned' ? '已扫码，请在手机微信确认' : '请用手机微信扫描二维码')
            .fontSize(13).fontColor($r('app.color.wb_text'));
          Button('取消扫码', { type: ButtonType.Normal })
            .height(30).fontSize(12).borderRadius(6).padding({ left: 10, right: 10 })
            .fontColor($r('app.color.wb_text')).backgroundColor($r('app.color.wb_hover'))
            .onClick(() => {
              this.stopQrPoll();
              this.qrActive = false;
            });
        }.width('100%').alignItems(HorizontalAlign.Center).padding(10)
          .backgroundColor($r('app.color.wb_surface'))
          .border({ width: 1, color: $r('app.color.wb_border'), radius: 8 });
      }

      if (this.configOpen) {
        Column({ space: 8 }) {
          Flex({ wrap: FlexWrap.Wrap }) {
            Button(
              this.wechatState?.threadMode === 'superagent'
                ? '会话：SuperAgent 并发'
                : (this.wechatState?.threadMode === 'new_thread' ? '会话：每条新建' : '会话：延续同一对话'),
              { type: ButtonType.Normal }
            )
              .height(32).fontSize(12).borderRadius(6).padding({ left: 10, right: 10 }).margin({ right: 6, bottom: 4 })
              .fontColor($r('app.color.wb_text')).backgroundColor($r('app.color.wb_surface'))
              .border({ width: 1, color: $r('app.color.wb_border') })
              .onClick(() => {
                const cur = this.wechatState?.threadMode ?? 'reuse_thread';
                const nextMode = cur === 'reuse_thread'
                  ? 'new_thread'
                  : (cur === 'new_thread' ? 'superagent' : 'reuse_thread');
                this.onUpdateConfig({ threadMode: nextMode });
              });
            Button((this.wechatState?.allowWrite ?? true) ? '主动推送：允许（需审批）' : '主动推送：已关闭', { type: ButtonType.Normal })
              .height(32).fontSize(12).borderRadius(6).padding({ left: 10, right: 10 }).margin({ right: 6, bottom: 4 })
              .fontColor((this.wechatState?.allowWrite ?? true) ? $r('app.color.wb_amber') : $r('app.color.wb_text'))
              .backgroundColor($r('app.color.wb_surface')).border({ width: 1, color: $r('app.color.wb_border') })
              .onClick(() => {
                this.onUpdateConfig({ allowWrite: !(this.wechatState?.allowWrite ?? true) });
              });
            Button((this.wechatState?.remoteApproval ?? true) ? '远程授权：已开启' : '远程授权：已关闭', { type: ButtonType.Normal })
              .height(32).fontSize(12).borderRadius(6).padding({ left: 10, right: 10 }).margin({ bottom: 4 })
              .fontColor((this.wechatState?.remoteApproval ?? true) ? $r('app.color.wb_accent_text') : $r('app.color.wb_text'))
              .backgroundColor($r('app.color.wb_surface')).border({ width: 1, color: $r('app.color.wb_border') })
              .onClick(() => {
                this.onUpdateConfig({ remoteApproval: !(this.wechatState?.remoteApproval ?? true) });
              });
          }.width('100%');
          TextInput({ text: this.editAllowedUsers, placeholder: '额外白名单微信 ID（逗号分隔，留空仅本人）' })
            .height(36).fontSize(13)
            .onChange((v: string) => { this.editAllowedUsers = v; });
          TextInput({ text: this.editBaseUrl, placeholder: 'iLink 服务地址（默认 https://ilinkai.weixin.qq.com）' })
            .height(36).fontSize(13)
            .onChange((v: string) => { this.editBaseUrl = v; });
          Button('保存策略', { type: ButtonType.Normal }).height(32).fontSize(13).borderRadius(6)
            .padding({ left: 12, right: 12 }).fontColor(Color.White).backgroundColor($r('app.color.wb_blue'))
            .onClick(() => { this.savePolicy(); });
          Text('微信指令：/pending 待审批 · 批准/拒绝/确认批准 编号 · 1-4 选快捷项 · /new 新对话 · /help 帮助').fontSize(12).fontColor($r('app.color.wb_muted'));
          if (this.wechatState && this.wechatState.recentMessages.length > 0) {
            Column({ space: 4 }) {
              Text('最近消息（' + this.wechatState.recentMessages.length + '）')
                .fontSize(12).fontWeight(FontWeight.Medium).fontColor($r('app.color.wb_text'));
              ForEach(this.wechatState.recentMessages.slice(0, 6), (item: WechatRecentMessageRecord) => {
                Row({ space: 6 }) {
                  Text((item.direction === 'IN' ? '收' : '发') + '·' + item.status)
                    .fontSize(11).fontColor(item.status === 'REJECTED' || item.status === 'FAILED' ? $r('app.color.wb_amber') : $r('app.color.wb_accent_text'));
                  Text(item.preview).fontSize(12).fontColor($r('app.color.wb_text')).maxLines(1).layoutWeight(1);
                }.width('100%');
              }, (item: WechatRecentMessageRecord) => item.id);
            }.width('100%').alignItems(HorizontalAlign.Start);
          }
        }.width('100%').alignItems(HorizontalAlign.Start).padding({ top: 6 });
      }
    }.width('100%').alignItems(HorizontalAlign.Start).padding(10)
      .backgroundColor($r('app.color.wb_canvas')).border({ width: 1, color: $r('app.color.wb_border'), radius: 8 });
  }
}
