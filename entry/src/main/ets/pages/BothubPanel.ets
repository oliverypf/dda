import {
  BotApprovalCheckinRecord,
  bothubBotStatusLabel,
  bothubHandoffPolicyLabel,
  bothubSpaceKindLabel,
  BotProfileRecord,
  BotRoomMessageRecord,
  BotRoomRecord,
  BotRoutineRecord,
  BotSpaceArtifactRecord
} from '@dda/workbench-shared';

@Component
export struct BothubPanel {
  @Prop bots: BotProfileRecord[] = [];
  @Prop rooms: BotRoomRecord[] = [];
  @Prop selectedRoomId: string = '';
  @Prop messages: BotRoomMessageRecord[] = [];
  @Prop routines: BotRoutineRecord[] = [];
  @Prop spaces: BotSpaceArtifactRecord[] = [];
  @Prop checkins: BotApprovalCheckinRecord[] = [];
  @Prop notice: string = '';

  onSelectRoom: (roomId: string) => void = () => {};
  onSendMessage: (roomId: string, text: string) => void = () => {};
  onCreateGroup: (title: string) => void = () => {};
  onTeachRoutine: (botId: string, title: string, demo: string) => void = () => {};
  onRunRoutine: (roomId: string, routineId: string) => void = () => {};
  onResolveCheckin: (checkinId: string, approved: boolean) => void = () => {};
  onRunPact: (roomId: string, topic: string) => void = () => {};
  onRefresh: () => void = () => {};

  @State draftText: string = '';
  @State newGroupTitle: string = '';
  @State teachTitle: string = '';
  @State teachDemo: string = '';
  @State pactTopic: string = '';

  private activeRoom(): BotRoomRecord | null {
    for (let i = 0; i < this.rooms.length; i += 1) {
      if (this.rooms[i].roomId === this.selectedRoomId) {
        return this.rooms[i];
      }
    }
    return this.rooms.length > 0 ? this.rooms[0] : null;
  }

  private roomMessages(roomId: string): BotRoomMessageRecord[] {
    const out: BotRoomMessageRecord[] = [];
    for (let i = 0; i < this.messages.length; i += 1) {
      if (this.messages[i].roomId === roomId) {
        out.push(this.messages[i]);
      }
    }
    return out;
  }

  private pendingCheckins(roomId: string): BotApprovalCheckinRecord[] {
    const out: BotApprovalCheckinRecord[] = [];
    for (let i = 0; i < this.checkins.length; i += 1) {
      if (this.checkins[i].roomId === roomId && this.checkins[i].status === 'PENDING') {
        out.push(this.checkins[i]);
      }
    }
    return out;
  }

  build() {
    Scroll() {
      Column({ space: 12 }) {
        Row({ space: 8 }) {
          Column({ space: 2 }) {
            Text('智能体与群聊（BotHub）').fontSize(18).fontWeight(FontWeight.Bold).fontColor($r('app.color.wb_text'));
            Text('Grok Bot 多 Bot 接力 · Dot 私密隔离 · Muse 共享 Space').fontSize(12).fontColor($r('app.color.wb_muted'));
          }.layoutWeight(1).alignItems(HorizontalAlign.Start);
          Button('刷新', { type: ButtonType.Normal }).height(34).fontSize(13).borderRadius(6)
            .fontColor($r('app.color.wb_text')).backgroundColor($r('app.color.wb_canvas'))
            .border({ width: 1, color: $r('app.color.wb_border') })
            .onClick(() => this.onRefresh());
        }.width('100%');

        if (this.notice.length > 0) {
          Text(this.notice).fontSize(13).fontColor($r('app.color.wb_accent_text'))
            .width('100%').padding(8).borderRadius(6).backgroundColor($r('app.color.wb_selected'));
        }

        Row({ space: 6 }) {
          ForEach(this.rooms, (r: BotRoomRecord) => {
            Button(r.title, { type: ButtonType.Normal }).height(32).fontSize(12).borderRadius(6)
              .fontColor(this.selectedRoomId === r.roomId ? Color.White : $r('app.color.wb_text'))
              .backgroundColor(this.selectedRoomId === r.roomId ? $r('app.color.wb_blue') : $r('app.color.wb_canvas'))
              .border({ width: 1, color: $r('app.color.wb_border') })
              .onClick(() => this.onSelectRoom(r.roomId));
          }, (r: BotRoomRecord) => r.roomId);
        }.width('100%');

        Row({ space: 8 }) {
          TextInput({ placeholder: '新建协作群名称', text: this.newGroupTitle })
            .layoutWeight(1).height(34).fontSize(13)
            .onChange((val: string) => { this.newGroupTitle = val; });
          Button('建群', { type: ButtonType.Normal }).height(34).fontSize(13).borderRadius(6)
            .fontColor($r('app.color.wb_text')).backgroundColor($r('app.color.wb_canvas'))
            .border({ width: 1, color: $r('app.color.wb_border') })
            .onClick(() => {
              const name = this.newGroupTitle.trim();
              if (!name) return;
              this.onCreateGroup(name);
              this.newGroupTitle = '';
            });
        }.width('100%');

        if (this.activeRoom() !== null) {
          Column({ space: 8 }) {
            Text(this.activeRoom()!.title + ' · ' + bothubHandoffPolicyLabel(this.activeRoom()!.handoffPolicy))
              .fontSize(14).fontWeight(FontWeight.Medium).fontColor($r('app.color.wb_text'));
            ForEach(this.pendingCheckins(this.activeRoom()!.roomId), (chk: BotApprovalCheckinRecord) => {
              Row({ space: 8 }) {
                Column({ space: 2 }) {
                  Text('待确认：' + chk.title).fontSize(13).fontWeight(FontWeight.Medium).fontColor($r('app.color.wb_text'));
                  Text(chk.summary).fontSize(11).fontColor($r('app.color.wb_secondary'));
                }.layoutWeight(1).alignItems(HorizontalAlign.Start);
                Button('批准', { type: ButtonType.Normal }).height(30).fontSize(12).borderRadius(5)
                  .fontColor(Color.White).backgroundColor($r('app.color.wb_blue'))
                  .onClick(() => this.onResolveCheckin(chk.checkinId, true));
                Button('拒绝', { type: ButtonType.Normal }).height(30).fontSize(12).borderRadius(5)
                  .fontColor($r('app.color.wb_text')).backgroundColor(Color.Transparent)
                  .border({ width: 1, color: $r('app.color.wb_border') })
                  .onClick(() => this.onResolveCheckin(chk.checkinId, false));
              }.width('100%').padding(8).borderRadius(6).backgroundColor($r('app.color.wb_selected'));
            }, (chk: BotApprovalCheckinRecord) => chk.checkinId);

            ForEach(this.roomMessages(this.activeRoom()!.roomId), (m: BotRoomMessageRecord) => {
              Column({ space: 2 }) {
                Text(m.senderName + (m.senderHandle ? (' @' + m.senderHandle) : '') + (m.handoffFromBotId ? ' [接力]' : ''))
                  .fontSize(11).fontColor($r('app.color.wb_muted'));
                Text(m.text).fontSize(13).fontColor($r('app.color.wb_text'));
              }.width('100%').alignItems(HorizontalAlign.Start).padding(8).borderRadius(6)
                .backgroundColor(m.senderKind === 'HUMAN' ? $r('app.color.wb_selected') : $r('app.color.wb_canvas'))
                .border({ width: 1, color: $r('app.color.wb_border') });
            }, (m: BotRoomMessageRecord) => m.messageId);

            Row({ space: 6 }) {
              ForEach(this.bots, (b: BotProfileRecord) => {
                Button('@' + b.handle, { type: ButtonType.Normal }).height(28).fontSize(11).borderRadius(4)
                  .fontColor($r('app.color.wb_accent_text')).backgroundColor($r('app.color.wb_selected'))
                  .onClick(() => { this.draftText = '@' + b.handle + ' ' + this.draftText; });
              }, (b: BotProfileRecord) => b.botId);
            }.width('100%');

            Row({ space: 8 }) {
              TextInput({ placeholder: '输入消息、@handle 或 /help', text: this.draftText })
                .layoutWeight(1).height(38).fontSize(14)
                .onChange((val: string) => { this.draftText = val; });
              Button('发送', { type: ButtonType.Normal }).height(38).fontSize(14).borderRadius(6)
                .fontColor(Color.White).backgroundColor($r('app.color.wb_blue'))
                .onClick(() => {
                  const msg = this.draftText.trim();
                  if (!msg) return;
                  this.onSendMessage(this.activeRoom()!.roomId, msg);
                  this.draftText = '';
                });
            }.width('100%');
          }.width('100%').padding(12).borderRadius(8)
            .backgroundColor($r('app.color.wb_canvas')).border({ width: 1, color: $r('app.color.wb_border') });
        }

        Column({ space: 6 }) {
          Text('常驻智能体与 Teach a Task').fontSize(14).fontWeight(FontWeight.Medium).fontColor($r('app.color.wb_text'));
          ForEach(this.bots, (b: BotProfileRecord) => {
            Text('@' + b.handle + ' · ' + b.name + '（' + bothubBotStatusLabel(b.status) + '）')
              .fontSize(12).fontColor($r('app.color.wb_secondary')).width('100%');
          }, (b: BotProfileRecord) => b.botId);
          TextInput({ placeholder: '教学流程标题', text: this.teachTitle }).height(34).fontSize(13)
            .onChange((val: string) => { this.teachTitle = val; });
          TextInput({ placeholder: '示范：收集变更 -> 更新 Space -> [审批] 发送通知', text: this.teachDemo }).height(34).fontSize(13)
            .onChange((val: string) => { this.teachDemo = val; });
          Button('保存教学流程', { type: ButtonType.Normal }).height(34).fontSize(13).borderRadius(6)
            .fontColor($r('app.color.wb_text')).backgroundColor($r('app.color.wb_canvas'))
            .border({ width: 1, color: $r('app.color.wb_border') })
            .onClick(() => {
              if (!this.teachTitle.trim() || !this.teachDemo.trim()) return;
              this.onTeachRoutine('grok-ops', this.teachTitle.trim(), this.teachDemo.trim());
              this.teachTitle = '';
              this.teachDemo = '';
            });
          ForEach(this.routines, (rt: BotRoutineRecord) => {
            Row({ space: 8 }) {
              Text(rt.title + '（' + String(rt.steps.length) + ' 步）').fontSize(12).fontColor($r('app.color.wb_text')).layoutWeight(1);
              Button('运行', { type: ButtonType.Normal }).height(28).fontSize(12).borderRadius(5)
                .fontColor($r('app.color.wb_accent_text')).backgroundColor($r('app.color.wb_selected'))
                .onClick(() => {
                  const room = this.activeRoom();
                  if (room) this.onRunRoutine(room.roomId, rt.routineId);
                });
            }.width('100%');
          }, (rt: BotRoutineRecord) => rt.routineId);
        }.width('100%').padding(12).borderRadius(8)
          .backgroundColor($r('app.color.wb_canvas')).border({ width: 1, color: $r('app.color.wb_border') });

        Column({ space: 6 }) {
          Text('Meta Muse 共享 Space 与协调').fontSize(14).fontWeight(FontWeight.Medium).fontColor($r('app.color.wb_text'));
          ForEach(this.spaces, (sp: BotSpaceArtifactRecord) => {
            Column({ space: 2 }) {
              Text(sp.title + ' · ' + bothubSpaceKindLabel(sp.kind) + ' v' + String(sp.version))
                .fontSize(13).fontWeight(FontWeight.Medium).fontColor($r('app.color.wb_text'));
              Text(sp.content).fontSize(12).fontColor($r('app.color.wb_secondary'));
            }.width('100%').alignItems(HorizontalAlign.Start).padding(8).borderRadius(6)
              .backgroundColor($r('app.color.wb_selected'));
          }, (sp: BotSpaceArtifactRecord) => sp.spaceId);
          Row({ space: 8 }) {
            TextInput({ placeholder: '发起跨 Bot 隐私协调议题', text: this.pactTopic }).layoutWeight(1).height(34).fontSize(13)
              .onChange((val: string) => { this.pactTopic = val; });
            Button('协调', { type: ButtonType.Normal }).height(34).fontSize(13).borderRadius(6)
              .fontColor(Color.White).backgroundColor($r('app.color.wb_blue'))
              .onClick(() => {
                const room = this.activeRoom();
                if (!room || !this.pactTopic.trim()) return;
                this.onRunPact(room.roomId, this.pactTopic.trim());
                this.pactTopic = '';
              });
          }.width('100%');
        }.width('100%').padding(12).borderRadius(8)
          .backgroundColor($r('app.color.wb_canvas')).border({ width: 1, color: $r('app.color.wb_border') });
      }.width('100%').padding(12);
    }.width('100%').height('100%');
  }
}
