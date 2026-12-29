import {
  CONNECTOR_TEMPLATES,
  ConnectorRecord,
  ConnectorTemplate,
  ConnectorTestResult,
  ConnectorUpsertInput
} from '../services/LocalConnectors';
import {
  WechatConfigPatch,
  WechatLocalState,
  WechatQrPollResult,
  WechatQrStartResult
} from '../services/LocalWechat';
import { WechatSettingsView } from './WechatSettingsView';

@Component
export struct ConnectorsSettingsView {
  @Prop connectors: ConnectorRecord[] = [];
  onSaveConnector: (input: ConnectorUpsertInput) => Promise<void> = async () => {};
  onDeleteConnector: (id: string) => Promise<void> = async () => {};
  onTestConnector: (id: string) => Promise<ConnectorTestResult> = async () => ({
    ok: false, toolNames: [], message: '未就绪', latencyMs: 0
  });
  @Prop wechatState: WechatLocalState | undefined = undefined;
  onWechatStartQr: () => Promise<WechatQrStartResult> = async () => ({
    ok: false, qrcode: '', qrcodeImgContent: '', error: '未就绪'
  });
  onWechatPollQr: (qrcode: string) => Promise<WechatQrPollResult> = async () => ({
    ok: false, status: 'wait', error: '未就绪'
  });
  onWechatUpdateConfig: (patch: WechatConfigPatch) => Promise<void> = async () => {};
  onWechatLogout: () => Promise<void> = async () => {};

  @State private editorOpen: boolean = false;
  @State private draftId: string = 'github';
  @State private draftName: string = 'GitHub';
  @State private draftDesc: string = '';
  @State private draftType: string = 'github';
  @State private draftBaseUrl: string = 'https://api.github.com';
  @State private draftHealthPath: string = '/meta';
  @State private draftAuthType: string = 'bearer';
  @State private draftHeaderName: string = 'X-API-Key';
  @State private draftSecret: string = '';
  @State private draftEnabled: boolean = true;
  @State private draftAllowWrite: boolean = false;
  @State private draftError: string = '';
  @State private statusMsg: string = '';
  @State private testingId: string = '';

  private loadTemplate(tpl: ConnectorTemplate): void {
    this.draftId = tpl.id;
    this.draftName = tpl.name;
    this.draftDesc = tpl.description;
    this.draftType = tpl.type;
    this.draftBaseUrl = tpl.baseUrl;
    this.draftHealthPath = tpl.healthPath;
    this.draftAuthType = tpl.authType;
    this.draftHeaderName = tpl.headerName ?? 'X-API-Key';
    this.draftSecret = '';
    this.draftEnabled = true;
    this.draftAllowWrite = tpl.allowWrite;
    this.draftError = '';
    this.editorOpen = true;
  }

  private editRecord(rec: ConnectorRecord): void {
    this.draftId = rec.id;
    this.draftName = rec.name;
    this.draftDesc = rec.description;
    this.draftType = rec.type;
    this.draftBaseUrl = rec.baseUrl;
    this.draftHealthPath = rec.healthPath ?? '';
    this.draftAuthType = rec.authType;
    this.draftHeaderName = rec.headerName ?? 'X-API-Key';
    this.draftSecret = '';
    this.draftEnabled = rec.enabled;
    this.draftAllowWrite = rec.allowWrite;
    this.draftError = '';
    this.editorOpen = true;
  }

  private async submit(): Promise<void> {
    this.draftError = '';
    try {
      await this.onSaveConnector({
        id: this.draftId,
        name: this.draftName,
        description: this.draftDesc,
        type: this.draftType,
        enabled: this.draftEnabled,
        allowWrite: this.draftAllowWrite,
        baseUrl: this.draftBaseUrl,
        healthPath: this.draftHealthPath,
        authType: this.draftAuthType,
        headerName: this.draftHeaderName,
        secretValue: this.draftSecret.trim() || undefined
      });
      this.draftSecret = '';
      this.editorOpen = false;
      this.statusMsg = '连接器已保存（凭据已隔离存入系统安全存储 AssetStore）';
    } catch (err) {
      this.draftError = (err as Error).message ?? '保存连接器失败';
    }
  }

  private async runTest(id: string): Promise<void> {
    this.testingId = id;
    try {
      const res = await this.onTestConnector(id);
      this.statusMsg = id + ' · ' + res.message + ' (' + res.latencyMs + 'ms)';
    } finally {
      this.testingId = '';
    }
  }

  build() {
    Column({ space: 10 }) {
      Text('连接器（个人微信 / GitHub / REST / MCP）').fontSize(17).fontWeight(FontWeight.Bold).fontColor($r('app.color.wb_text'));
      Text('凭据独立保存在系统 AssetStore 中，不写入对话记录；所有外部写操作（含 Agent 主动推送微信）均须开启允许写入并经过人工审批。')
        .fontSize(13).fontColor($r('app.color.wb_muted'));

      WechatSettingsView({
        wechatState: this.wechatState,
        onStartQr: this.onWechatStartQr,
        onPollQr: this.onWechatPollQr,
        onUpdateConfig: this.onWechatUpdateConfig,
        onLogout: this.onWechatLogout
      });

      if (this.statusMsg) {
        Text(this.statusMsg).fontSize(13).fontColor($r('app.color.wb_accent_text'));
      }

      Flex({ wrap: FlexWrap.Wrap }) {
        ForEach(CONNECTOR_TEMPLATES, (tpl: ConnectorTemplate) => {
          Button('+ ' + tpl.name, { type: ButtonType.Normal })
            .height(32).fontSize(13).borderRadius(6).padding({ left: 10, right: 10 }).margin({ right: 6, bottom: 6 })
            .fontColor($r('app.color.wb_accent_text')).backgroundColor($r('app.color.wb_selected'))
            .onClick(() => this.loadTemplate(tpl));
        }, (tpl: ConnectorTemplate) => tpl.id);
      }.width('100%');

      if (this.editorOpen) {
        Column({ space: 8 }) {
          Text('配置连接器').fontSize(15).fontWeight(FontWeight.Medium).fontColor($r('app.color.wb_text'));
          TextInput({ text: this.draftId, placeholder: '连接器 ID（如 github）' }).height(38).fontSize(14)
            .onChange((v: string) => { this.draftId = v; });
          TextInput({ text: this.draftName, placeholder: '显示名称' }).height(38).fontSize(14)
            .onChange((v: string) => { this.draftName = v; });
          TextInput({ text: this.draftBaseUrl, placeholder: '服务 URL（如 https://api.github.com）' }).height(38).fontSize(14)
            .onChange((v: string) => { this.draftBaseUrl = v; });
          TextInput({ text: this.draftHealthPath, placeholder: '健康检查路径（可选，如 /health）' }).height(38).fontSize(14)
            .onChange((v: string) => { this.draftHealthPath = v; });
          TextInput({ text: this.draftSecret, placeholder: 'API Token / Secret（留空则保留已存凭据）' })
            .type(InputType.Password).height(38).fontSize(14)
            .onChange((v: string) => { this.draftSecret = v; });
          Row({ space: 8 }) {
            Button(this.draftEnabled ? '状态：已启用' : '状态：已停用', { type: ButtonType.Normal })
              .height(32).fontSize(13).borderRadius(6).padding({ left: 10, right: 10 })
              .fontColor($r('app.color.wb_text')).backgroundColor($r('app.color.wb_canvas'))
              .border({ width: 1, color: $r('app.color.wb_border') })
              .onClick(() => { this.draftEnabled = !this.draftEnabled; });
            Button(this.draftAllowWrite ? '写入：允许（仍需审批）' : '写入：只读', { type: ButtonType.Normal })
              .height(32).fontSize(13).borderRadius(6).padding({ left: 10, right: 10 })
              .fontColor(this.draftAllowWrite ? $r('app.color.wb_amber') : $r('app.color.wb_text'))
              .backgroundColor($r('app.color.wb_canvas')).border({ width: 1, color: $r('app.color.wb_border') })
              .onClick(() => { this.draftAllowWrite = !this.draftAllowWrite; });
          }.width('100%');
          if (this.draftError) {
            Text(this.draftError).fontSize(13).fontColor($r('app.color.wb_red'));
          }
          Row({ space: 8 }) {
            Button('保存连接器', { type: ButtonType.Normal }).height(34).fontSize(14).borderRadius(6)
              .padding({ left: 12, right: 12 }).fontColor(Color.White).backgroundColor($r('app.color.wb_blue'))
              .onClick(() => { this.submit(); });
            Button('取消', { type: ButtonType.Normal }).height(34).fontSize(14).borderRadius(6)
              .padding({ left: 12, right: 12 }).fontColor($r('app.color.wb_text')).backgroundColor($r('app.color.wb_hover'))
              .onClick(() => { this.editorOpen = false; });
          }
        }.width('100%').alignItems(HorizontalAlign.Start).padding(10)
          .backgroundColor($r('app.color.wb_canvas')).border({ width: 1, color: $r('app.color.wb_border'), radius: 8 });
      }

      if (this.connectors.length === 0) {
        Text('尚未配置连接器。').fontSize(14).fontColor($r('app.color.wb_muted'));
      } else {
        ForEach(this.connectors, (rec: ConnectorRecord) => {
          Column({ space: 5 }) {
            Row({ space: 6 }) {
              Text(rec.name + ' (' + rec.type + ')').fontSize(14).fontWeight(FontWeight.Medium)
                .fontColor($r('app.color.wb_text')).layoutWeight(1);
              Text(rec.enabled ? (rec.hasSecret ? '已配凭据' : '已启用') : '已停用')
                .fontSize(12).fontColor($r('app.color.wb_secondary'));
            }.width('100%');
            if (rec.baseUrl) {
              Text(rec.baseUrl).fontSize(12).fontColor($r('app.color.wb_muted'));
            }
            Row({ space: 6 }) {
              Button(this.testingId === rec.id ? '测试中…' : '测试连接', { type: ButtonType.Normal })
                .height(30).fontSize(12).borderRadius(5).padding({ left: 8, right: 8 })
                .fontColor($r('app.color.wb_accent_text')).backgroundColor($r('app.color.wb_selected'))
                .enabled(this.testingId !== rec.id)
                .onClick(() => { this.runTest(rec.id); });
              Button('编辑', { type: ButtonType.Normal }).height(30).fontSize(12).borderRadius(5)
                .padding({ left: 8, right: 8 }).fontColor($r('app.color.wb_text'))
                .backgroundColor($r('app.color.wb_canvas')).border({ width: 1, color: $r('app.color.wb_border') })
                .onClick(() => this.editRecord(rec));
              Button('删除', { type: ButtonType.Normal }).height(30).fontSize(12).borderRadius(5)
                .padding({ left: 8, right: 8 }).fontColor($r('app.color.wb_red'))
                .backgroundColor($r('app.color.wb_canvas')).border({ width: 1, color: $r('app.color.wb_border') })
                .onClick(() => { this.onDeleteConnector(rec.id); });
            }
          }.width('100%').alignItems(HorizontalAlign.Start).padding(10)
            .backgroundColor($r('app.color.wb_canvas')).border({ width: 1, color: $r('app.color.wb_border'), radius: 7 });
        }, (rec: ConnectorRecord) => rec.id + ':' + rec.updatedAtMs);
      }
    }.width('100%').alignItems(HorizontalAlign.Start);
  }
}
