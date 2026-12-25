import {
  buildSchedulePayloadFromDraft,
  createDraftFromSchedule,
  createDraftFromTemplate,
  createEmptyScheduleDraft,
  formatScheduleRuleSummary,
  formatTimestamp,
  SCHEDULE_TEMPLATES,
  SCHEDULE_WEEKDAYS,
  ScheduleCreateInput,
  ScheduleFormDraft,
  ScheduleRecord,
  ScheduleTemplate,
  ScheduleWeekdayOption
} from '@dda/workbench-shared';
import { StoredProject } from '../services/WorkbenchStore';

@Component
export struct SchedulesPanel {
  @Prop schedules: ScheduleRecord[] = [];
  @Prop projects: StoredProject[] = [];
  @Prop currentProjectId: string = '__projectless__';
  @Prop notice: string = '';
  onCreate: (input: ScheduleCreateInput) => Promise<void> = async () => {};
  onUpdate: (id: string, input: ScheduleCreateInput) => Promise<void> = async () => {};
  onToggleEnabled: (id: string, enabled: boolean) => Promise<void> = async () => {};
  onDelete: (id: string) => Promise<void> = async () => {};
  onRunNow: (schedule: ScheduleRecord) => Promise<void> = async () => {};
  onOpenThread: (threadId: string) => void = () => {};

  @State private editorOpen: boolean = false;
  @State private draft: ScheduleFormDraft = createEmptyScheduleDraft('__projectless__');
  @State private formError: string = '';
  @State private saving: boolean = false;

  private projectName(projectId: string): string {
    if (!projectId || projectId === '__projectless__') { return '通用对话（不绑定项目）'; }
    const found = this.projects.find((p: StoredProject) => p.id === projectId);
    return found ? found.name : projectId;
  }

  private statusLabel(status?: string): string {
    switch (status) {
      case 'RUNNING': return '执行中';
      case 'SUCCEEDED': return '上次成功';
      case 'FAILED': return '上次失败';
      case 'CANCELLED': return '已取消';
      case 'SKIPPED': return '已跳过';
      default: return '未执行';
    }
  }

  private toggleWeekday(day: number): void {
    const nextDays = this.draft.daysOfWeek.slice();
    const pos = nextDays.indexOf(day);
    if (pos >= 0) {
      nextDays.splice(pos, 1);
    } else {
      nextDays.push(day);
    }
    this.draft = {
      mode: this.draft.mode,
      scheduleId: this.draft.scheduleId,
      name: this.draft.name,
      description: this.draft.description,
      prompt: this.draft.prompt,
      kind: this.draft.kind,
      timeOfDay: this.draft.timeOfDay,
      daysOfWeek: nextDays,
      intervalMinutes: this.draft.intervalMinutes,
      runAtLocal: this.draft.runAtLocal,
      cron: this.draft.cron,
      timezone: this.draft.timezone,
      projectId: this.draft.projectId,
      threadMode: this.draft.threadMode,
      catchUpPolicy: this.draft.catchUpPolicy,
      model: this.draft.model,
      reasoningEffort: this.draft.reasoningEffort,
      enabled: this.draft.enabled
    };
  }

  private updateDraftField(patchKind: string, value: string): void {
    const d = this.draft;
    this.draft = {
      mode: d.mode,
      scheduleId: d.scheduleId,
      name: patchKind === 'name' ? value : d.name,
      description: patchKind === 'description' ? value : d.description,
      prompt: patchKind === 'prompt' ? value : d.prompt,
      kind: patchKind === 'kind' ? value : d.kind,
      timeOfDay: patchKind === 'timeOfDay' ? value : d.timeOfDay,
      daysOfWeek: d.daysOfWeek.slice(),
      intervalMinutes: patchKind === 'intervalMinutes' ? value : d.intervalMinutes,
      runAtLocal: patchKind === 'runAtLocal' ? value : d.runAtLocal,
      cron: patchKind === 'cron' ? value : d.cron,
      timezone: patchKind === 'timezone' ? value : d.timezone,
      projectId: patchKind === 'projectId' ? value : d.projectId,
      threadMode: patchKind === 'threadMode' ? value : d.threadMode,
      catchUpPolicy: patchKind === 'catchUpPolicy' ? value : d.catchUpPolicy,
      model: patchKind === 'model' ? value : d.model,
      reasoningEffort: patchKind === 'reasoningEffort' ? value : d.reasoningEffort,
      enabled: d.enabled
    };
  }

  private async submitDraft(): Promise<void> {
    if (this.saving) { return; }
    this.formError = '';
    const built = buildSchedulePayloadFromDraft(this.draft);
    if (!built.ok || !built.payload) {
      this.formError = built.error ?? '定时任务参数无效';
      return;
    }
    this.saving = true;
    try {
      if (this.draft.mode === 'edit' && this.draft.scheduleId) {
        await this.onUpdate(this.draft.scheduleId, built.payload);
      } else {
        await this.onCreate(built.payload);
      }
      this.editorOpen = false;
    } catch (err) {
      this.formError = (err as Error).message ?? '保存失败';
    } finally {
      this.saving = false;
    }
  }

  @Builder
  private kindChip(kind: string, label: string) {
    Button(label, { type: ButtonType.Normal })
      .height(32).fontSize(13).padding({ left: 10, right: 10 }).borderRadius(6)
      .fontColor(this.draft.kind === kind ? Color.White : $r('app.color.wb_text'))
      .backgroundColor(this.draft.kind === kind ? $r('app.color.wb_blue') : $r('app.color.wb_canvas'))
      .border({ width: 1, color: this.draft.kind === kind ? $r('app.color.wb_blue') : $r('app.color.wb_border') })
      .onClick(() => this.updateDraftField('kind', kind));
  }

  build() {
    Column({ space: 12 }) {
      Row({ space: 8 }) {
        Column({ space: 2 }) {
          Text('定时任务').fontSize(19).fontWeight(FontWeight.Bold).fontColor($r('app.color.wb_text'));
          Text('按周期自动在后台执行巡检、盯盘或汇总任务，并持久化运行记录。')
            .fontSize(13).fontColor($r('app.color.wb_muted'));
        }.alignItems(HorizontalAlign.Start).layoutWeight(1);
        Button(this.editorOpen ? '收起表单' : '+ 新建定时', { type: ButtonType.Normal })
          .height(36).fontSize(14).borderRadius(6).padding({ left: 12, right: 12 })
          .fontColor(Color.White).backgroundColor($r('app.color.wb_blue'))
          .onClick(() => {
            if (this.editorOpen) {
              this.editorOpen = false;
            } else {
              this.formError = '';
              this.draft = createEmptyScheduleDraft(this.currentProjectId);
              this.editorOpen = true;
            }
          });
      }.width('100%');

      if (this.notice) {
        Text(this.notice).fontSize(13).fontColor($r('app.color.wb_accent_text')).width('100%');
      }

      if (this.editorOpen) {
        Column({ space: 8 }) {
          Text(this.draft.mode === 'edit' ? '编辑定时任务' : '新建定时任务')
            .fontSize(16).fontWeight(FontWeight.Medium).fontColor($r('app.color.wb_text'));
          TextInput({ text: this.draft.name, placeholder: '任务名称，如：每日代码健康巡检' })
            .height(40).fontSize(14).onChange((v: string) => this.updateDraftField('name', v));
          TextInput({ text: this.draft.description, placeholder: '简短说明（可选）' })
            .height(38).fontSize(14).onChange((v: string) => this.updateDraftField('description', v));
          TextArea({ text: this.draft.prompt, placeholder: '到期时自动发送给 dda 的任务 Prompt' })
            .height(92).fontSize(14).backgroundColor($r('app.color.wb_canvas'))
            .border({ width: 1, color: $r('app.color.wb_border'), radius: 6 })
            .onChange((v: string) => this.updateDraftField('prompt', v));

          Flex({ wrap: FlexWrap.Wrap }) {
            this.kindChip('daily', '每天');
            Row().width(6);
            this.kindChip('weekly', '每周');
            Row().width(6);
            this.kindChip('interval', '间隔');
            Row().width(6);
            this.kindChip('once', '单次');
            Row().width(6);
            this.kindChip('cron', 'Cron');
          }.width('100%');

          if (this.draft.kind === 'daily' || this.draft.kind === 'weekly') {
            Row({ space: 8 }) {
              Text('执行时间').fontSize(13).fontColor($r('app.color.wb_secondary'));
              TextInput({ text: this.draft.timeOfDay, placeholder: 'HH:MM 如 09:00' })
                .height(38).width(120).fontSize(14)
                .onChange((v: string) => this.updateDraftField('timeOfDay', v));
            }.width('100%');
            Flex({ wrap: FlexWrap.Wrap }) {
              ForEach(SCHEDULE_WEEKDAYS, (day: ScheduleWeekdayOption) => {
                Button(day.shortLabel, { type: ButtonType.Normal })
                  .height(30).width(36).fontSize(13).borderRadius(15).margin({ right: 6, bottom: 4 })
                  .fontColor(this.draft.daysOfWeek.indexOf(day.value) >= 0 ? Color.White : $r('app.color.wb_text'))
                  .backgroundColor(this.draft.daysOfWeek.indexOf(day.value) >= 0 ? $r('app.color.wb_blue') : $r('app.color.wb_canvas'))
                  .border({ width: 1, color: $r('app.color.wb_border') })
                  .onClick(() => this.toggleWeekday(day.value));
              }, (day: ScheduleWeekdayOption) => String(day.value));
            }.width('100%');
          } else if (this.draft.kind === 'interval') {
            Row({ space: 8 }) {
              Text('间隔分钟数').fontSize(13).fontColor($r('app.color.wb_secondary'));
              TextInput({ text: this.draft.intervalMinutes, placeholder: '60' })
                .height(38).width(120).fontSize(14)
                .onChange((v: string) => this.updateDraftField('intervalMinutes', v));
            }.width('100%');
          } else if (this.draft.kind === 'once') {
            TextInput({ text: this.draft.runAtLocal, placeholder: '2026-12-25T09:00' })
              .height(38).fontSize(14).onChange((v: string) => this.updateDraftField('runAtLocal', v));
          } else {
            TextInput({ text: this.draft.cron, placeholder: '5 段 Cron，如 0 9 * * 1-5' })
              .height(38).fontSize(14).onChange((v: string) => this.updateDraftField('cron', v));
          }

          Row({ space: 8 }) {
            Button(this.draft.threadMode === 'reuse_thread' ? '会话模式：复用原会话' : '会话模式：新建会话',
              { type: ButtonType.Normal }).height(34).fontSize(13).borderRadius(6)
              .padding({ left: 10, right: 10 }).fontColor($r('app.color.wb_text'))
              .backgroundColor($r('app.color.wb_canvas')).border({ width: 1, color: $r('app.color.wb_border') })
              .onClick(() => this.updateDraftField('threadMode',
                this.draft.threadMode === 'reuse_thread' ? 'new_thread' : 'reuse_thread'));
            Button(this.draft.catchUpPolicy === 'skip_missed' ? '错过窗口：跳过' : '错过窗口：补跑一次',
              { type: ButtonType.Normal }).height(34).fontSize(13).borderRadius(6)
              .padding({ left: 10, right: 10 }).fontColor($r('app.color.wb_text'))
              .backgroundColor($r('app.color.wb_canvas')).border({ width: 1, color: $r('app.color.wb_border') })
              .onClick(() => this.updateDraftField('catchUpPolicy',
                this.draft.catchUpPolicy === 'skip_missed' ? 'run_once' : 'skip_missed'));
          }.width('100%');

          if (this.formError) {
            Text(this.formError).fontSize(13).fontColor($r('app.color.wb_red'));
          }
          Row({ space: 8 }) {
            Button(this.saving ? '保存中…' : '保存定时任务', { type: ButtonType.Normal })
              .height(36).fontSize(14).borderRadius(6).padding({ left: 14, right: 14 })
              .fontColor(Color.White).backgroundColor($r('app.color.wb_blue')).enabled(!this.saving)
              .onClick(() => { this.submitDraft(); });
            Button('取消', { type: ButtonType.Normal }).height(36).fontSize(14).borderRadius(6)
              .padding({ left: 12, right: 12 }).fontColor($r('app.color.wb_text'))
              .backgroundColor($r('app.color.wb_hover'))
              .onClick(() => { this.editorOpen = false; });
          }
        }.width('100%').alignItems(HorizontalAlign.Start).padding(12)
          .backgroundColor($r('app.color.wb_surface')).border({ width: 1, color: $r('app.color.wb_border'), radius: 8 });
      }

      Text('快捷场景模板').fontSize(15).fontWeight(FontWeight.Medium).fontColor($r('app.color.wb_secondary'));
      Column({ space: 6 }) {
        ForEach(SCHEDULE_TEMPLATES, (tpl: ScheduleTemplate) => {
          Row({ space: 8 }) {
            Column({ space: 2 }) {
              Text(tpl.name).fontSize(14).fontWeight(FontWeight.Medium).fontColor($r('app.color.wb_text'));
              Text(tpl.description).fontSize(12).fontColor($r('app.color.wb_muted')).maxLines(2);
            }.alignItems(HorizontalAlign.Start).layoutWeight(1);
            Button('套用模板', { type: ButtonType.Normal }).height(32).fontSize(13).borderRadius(6)
              .padding({ left: 10, right: 10 }).fontColor($r('app.color.wb_accent_text'))
              .backgroundColor($r('app.color.wb_selected'))
              .onClick(() => {
                this.formError = '';
                this.draft = createDraftFromTemplate(tpl, this.currentProjectId);
                this.editorOpen = true;
              });
          }.width('100%').padding(10).backgroundColor($r('app.color.wb_surface'))
            .border({ width: 1, color: $r('app.color.wb_soft_border'), radius: 7 });
        }, (tpl: ScheduleTemplate) => tpl.templateId);
      }.width('100%');

      Text('已配置任务（' + this.schedules.length + '）').fontSize(15).fontWeight(FontWeight.Medium)
        .fontColor($r('app.color.wb_secondary'));
      if (this.schedules.length === 0) {
        Text('暂无定时任务。可点击上方「+ 新建定时」或套用模板创建。')
          .fontSize(14).fontColor($r('app.color.wb_muted'));
      } else {
        ForEach(this.schedules, (rec: ScheduleRecord) => {
          Column({ space: 6 }) {
            Row({ space: 8 }) {
              Column({ space: 2 }) {
                Text(rec.name).fontSize(15).fontWeight(FontWeight.Medium).fontColor($r('app.color.wb_text'));
                Text(formatScheduleRuleSummary(rec.schedule) + ' · ' + this.projectName(rec.projectId))
                  .fontSize(12).fontColor($r('app.color.wb_muted'));
              }.alignItems(HorizontalAlign.Start).layoutWeight(1);
              Text(this.statusLabel(rec.lastStatus)).fontSize(12)
                .padding({ left: 6, right: 6, top: 2, bottom: 2 }).borderRadius(4)
                .fontColor(rec.lastStatus === 'FAILED' ? $r('app.color.wb_red') : $r('app.color.wb_accent_text'))
                .backgroundColor(rec.lastStatus === 'FAILED' ? $r('app.color.wb_warning_bg') : $r('app.color.wb_selected'));
            }.width('100%');
            if (rec.nextRunAtMs) {
              Text('下次触发：' + formatTimestamp(rec.nextRunAtMs)).fontSize(12).fontColor($r('app.color.wb_secondary'));
            }
            if (rec.lastSummary) {
              Text('最近结果：' + rec.lastSummary).fontSize(12).fontColor($r('app.color.wb_muted')).maxLines(2);
            }
            Flex({ wrap: FlexWrap.Wrap }) {
              Button('立即运行', { type: ButtonType.Normal }).height(30).fontSize(12).borderRadius(5)
                .padding({ left: 8, right: 8 }).margin({ right: 6, bottom: 4 })
                .fontColor(Color.White).backgroundColor($r('app.color.wb_blue'))
                .onClick(() => { this.onRunNow(rec); });
              Button(rec.enabled ? '暂停' : '启用', { type: ButtonType.Normal }).height(30).fontSize(12).borderRadius(5)
                .padding({ left: 8, right: 8 }).margin({ right: 6, bottom: 4 })
                .fontColor($r('app.color.wb_text')).backgroundColor($r('app.color.wb_canvas'))
                .border({ width: 1, color: $r('app.color.wb_border') })
                .onClick(() => { this.onToggleEnabled(rec.id, !rec.enabled); });
              if (rec.lastThreadId) {
                Button('查看会话', { type: ButtonType.Normal }).height(30).fontSize(12).borderRadius(5)
                  .padding({ left: 8, right: 8 }).margin({ right: 6, bottom: 4 })
                  .fontColor($r('app.color.wb_accent_text')).backgroundColor($r('app.color.wb_selected'))
                  .onClick(() => this.onOpenThread(rec.lastThreadId!));
              }
              Button('编辑', { type: ButtonType.Normal }).height(30).fontSize(12).borderRadius(5)
                .padding({ left: 8, right: 8 }).margin({ right: 6, bottom: 4 })
                .fontColor($r('app.color.wb_text')).backgroundColor($r('app.color.wb_canvas'))
                .border({ width: 1, color: $r('app.color.wb_border') })
                .onClick(() => {
                  this.formError = '';
                  this.draft = createDraftFromSchedule(rec);
                  this.editorOpen = true;
                });
              Button('删除', { type: ButtonType.Normal }).height(30).fontSize(12).borderRadius(5)
                .padding({ left: 8, right: 8 }).margin({ bottom: 4 })
                .fontColor($r('app.color.wb_red')).backgroundColor($r('app.color.wb_canvas'))
                .border({ width: 1, color: $r('app.color.wb_border') })
                .onClick(() => { this.onDelete(rec.id); });
            }
          }.width('100%').alignItems(HorizontalAlign.Start).padding(10)
            .backgroundColor($r('app.color.wb_surface'))
            .border({ width: 1, color: $r('app.color.wb_border'), radius: 8 });
        }, (rec: ScheduleRecord) => rec.id + ':' + rec.updatedAtMs + ':' + (rec.lastStatus ?? ''));
      }
    }.width('100%').alignItems(HorizontalAlign.Start);
  }
}
