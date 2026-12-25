import { CouncilDefinition, formatTimestamp } from '@dda/workbench-shared';
import { DreamRunRecord, StoredExperience } from '../services/WorkbenchStore';
import { LocalSkill } from '../services/LocalSkills';

@Component
export struct LocalKnowledgePanel {
  @Prop instructions: string = '';
  @Prop memories: string[] = [];
  @Prop skills: string[] = [];
  @Prop localSkills: LocalSkill[] = [];
  @Prop councils: CouncilDefinition[] = [];
  @Prop experiences: StoredExperience[] = [];
  @Prop dreamAutoEnabled: boolean = true;
  @Prop dreamRuns: DreamRunRecord[] = [];
  @Prop currentProjectId: string = 'default';
  @Prop currentProjectName: string = '本机工作区';
  @State private draftInstructions: string = '';
  @State private newKind: string = 'MEMORY';
  @State private newStatement: string = '';
  @State private newScope: string = 'global';
  @State private newSkillPrompt: string = '';
  @State private editingId: string = '';
  @State private editStatement: string = '';
  @State private editScope: string = '';
  @State private editConfidence: string = '0.85';
  @State private editSensitivity: string = 'INTERNAL';
  @State private showRetired: boolean = false;
  @State private councilFormOpen: boolean = false;
  @State private councilId: string = '';
  @State private councilName: string = '';
  @State private councilDesc: string = '';
  @State private councilMatches: string = '';
  @State private councilRounds: number = 2;
  @State private expert1Name: string = '架构师';
  @State private expert1Lens: string = '关注系统边界、模块解耦与可维护性';
  @State private expert2Name: string = '安全专家';
  @State private expert2Lens: string = '关注权限最小化、提示注入与数据泄露风险';
  @State private councilError: string = '';
  onInstructions: (text: string) => void = () => {};
  onChangeList: (isSkill: boolean, items: string[]) => void = () => {};
  onUseSkill: (text: string) => void = () => {};
  onDeleteLocalSkill: (name: string) => void = () => {};
  onSaveCouncil: (council: CouncilDefinition) => Promise<void> = async () => {};
  onDeleteCouncil: (id: string) => Promise<void> = async () => {};
  onExperiencesChange: (items: StoredExperience[]) => void = () => {};
  onRunDream: () => void = () => {};
  onToggleDreamAuto: (enabled: boolean) => void = () => {};
  onOpenSettingsPersonalization: () => void = () => {};

  aboutToAppear(): void {
    this.draftInstructions = this.instructions;
  }

  private activeByKind(kind: string): StoredExperience[] {
    return this.experiences.filter((item: StoredExperience) => {
      if (item.status !== 'ACTIVE' || item.kind !== kind) { return false; }
      if (kind === 'SKILL' && item.projectId && item.projectId !== this.currentProjectId) { return false; }
      return true;
    });
  }

  private retiredItems(): StoredExperience[] {
    return this.experiences.filter((item: StoredExperience) =>
      item.status === 'RETRACTED' || item.kind === 'SKIP');
  }

  private pendingItems(): StoredExperience[] {
    return this.experiences.filter((item: StoredExperience) =>
      item.status === 'PROPOSED' || item.status === 'CONFLICT');
  }

  private approvePending(item: StoredExperience): void {
    const next = this.experiences.map((entry: StoredExperience): StoredExperience => {
      if (item.conflictWithId && entry.id === item.conflictWithId) {
        return {
          id: entry.id, kind: entry.kind, statement: entry.statement, scope: entry.scope,
          confidence: entry.confidence, sensitivity: entry.sensitivity, status: 'RETRACTED',
          version: entry.version, projectId: entry.projectId, sourceRunId: entry.sourceRunId,
          updatedAtMs: Date.now(), expiresAtMs: entry.expiresAtMs
        };
      }
      if (entry.id !== item.id) { return entry; }
      return {
        id: entry.id, kind: entry.kind, statement: entry.statement, scope: entry.scope,
        confidence: entry.confidence, sensitivity: entry.sensitivity, status: 'ACTIVE',
        version: entry.version + 1, projectId: entry.projectId, sourceRunId: entry.sourceRunId,
        updatedAtMs: Date.now(), expiresAtMs: entry.expiresAtMs
      };
    });
    this.onExperiencesChange(next);
  }

  private async submitCouncil(): Promise<void> {
    this.councilError = '';
    const matches = this.councilMatches.split(/[,，]/).map((s: string) => s.trim()).filter((s: string) => s.length >= 2);
    const def: CouncilDefinition = {
      id: this.councilId.trim().toLowerCase(),
      name: this.councilName.trim(),
      description: this.councilDesc.trim() || '自定义专家委员会',
      source: 'user',
      enabled: true,
      matches: matches,
      rounds: this.councilRounds === 1 ? 1 : 2,
      experts: [
        { id: 'expert-1', name: this.expert1Name.trim(), role: 'Expert 1', lens: this.expert1Lens.trim() },
        { id: 'expert-2', name: this.expert2Name.trim(), role: 'Expert 2', lens: this.expert2Lens.trim() }
      ]
    };
    try {
      await this.onSaveCouncil(def);
      this.councilFormOpen = false;
      this.councilId = '';
      this.councilName = '';
      this.councilDesc = '';
      this.councilMatches = '';
    } catch (err) {
      this.councilError = (err as Error).message ?? '保存专家团失败';
    }
  }

  private startEdit(item: StoredExperience): void {
    this.editingId = item.id;
    this.editStatement = item.statement;
    this.editScope = item.scope;
    this.editConfidence = String(item.confidence);
    this.editSensitivity = item.sensitivity;
  }

  private saveEdit(item: StoredExperience): void {
    const statement = this.editStatement.trim();
    if (!statement) { return; }
    const conf = Number(this.editConfidence);
    const validConf = Number.isFinite(conf) ? Math.max(0, Math.min(1, conf)) : item.confidence;
    const updated: StoredExperience = {
      id: item.id,
      kind: item.kind,
      statement: statement.slice(0, 2000),
      scope: (this.editScope.trim() || item.scope).slice(0, 256),
      confidence: validConf,
      sensitivity: this.editSensitivity,
      status: item.status,
      version: item.version + 1,
      projectId: item.projectId,
      sourceRunId: item.sourceRunId,
      updatedAtMs: Date.now()
    };
    const next = this.experiences.map((entry: StoredExperience): StoredExperience =>
      entry.id === item.id ? updated : entry);
    this.editingId = '';
    this.onExperiencesChange(next);
  }

  private toggleStatus(item: StoredExperience): void {
    const nextStatus = item.status === 'ACTIVE' ? 'RETRACTED' : 'ACTIVE';
    const next = this.experiences.map((entry: StoredExperience): StoredExperience => {
      if (entry.id !== item.id) { return entry; }
      return {
        id: entry.id,
        kind: entry.kind,
        statement: entry.statement,
        scope: entry.scope,
        confidence: entry.confidence,
        sensitivity: entry.sensitivity,
        status: nextStatus,
        version: entry.version,
        projectId: entry.projectId,
        sourceRunId: entry.sourceRunId,
        updatedAtMs: Date.now()
      };
    });
    this.onExperiencesChange(next);
  }

  private deleteExperience(id: string): void {
    this.onExperiencesChange(this.experiences.filter((entry: StoredExperience) => entry.id !== id));
  }

  private addExperience(): void {
    const statement = this.newStatement.trim();
    if (!statement) { return; }
    const item: StoredExperience = {
      id: 'exp-' + Date.now() + '-' + this.experiences.length,
      kind: this.newKind,
      statement: statement.slice(0, 2000),
      scope: this.newScope.trim() || (this.newKind === 'SKILL' ? this.currentProjectName : 'global'),
      confidence: 0.9,
      sensitivity: 'INTERNAL',
      status: 'ACTIVE',
      version: 1,
      projectId: this.newKind === 'SKILL' ? this.currentProjectId : undefined,
      updatedAtMs: Date.now()
    };
    this.newStatement = '';
    this.onExperiencesChange([item].concat(this.experiences));
  }

  @Builder
  private experienceCard(item: StoredExperience) {
    Column({ space: 6 }) {
      Row({ space: 6 }) {
        Text(item.kind === 'SKILL' ? this.currentProjectName + ' 的一条技能' : '供以后参考的一条记忆')
          .fontSize(13).fontWeight(FontWeight.Medium).fontColor($r('app.color.wb_accent_text')).layoutWeight(1);
        Text('v' + item.version + ' · ' + item.sensitivity + ' · 置信 ' + Math.round(item.confidence * 100) + '%')
          .fontSize(12).fontColor($r('app.color.wb_muted'));
      }.width('100%');
      if (this.editingId === item.id) {
        TextArea({ text: this.editStatement, placeholder: '内容说明' })
          .height(68).maxLength(2000).fontSize(14).fontColor($r('app.color.wb_text'))
          .backgroundColor($r('app.color.wb_canvas')).border({ width: 1, color: $r('app.color.wb_border'), radius: 6 })
          .onChange((val: string) => { this.editStatement = val; });
        Row({ space: 6 }) {
          TextInput({ text: this.editScope, placeholder: '作用域' }).height(38).layoutWeight(1).fontSize(14)
            .onChange((val: string) => { this.editScope = val; });
          TextInput({ text: this.editConfidence, placeholder: '0-1' }).height(38).width(80).fontSize(14)
            .onChange((val: string) => { this.editConfidence = val; });
          Select([{ value: 'PUBLIC' }, { value: 'INTERNAL' }, { value: 'SENSITIVE' }, { value: 'RESTRICTED' }])
            .value(this.editSensitivity).height(38)
            .onSelect((_i: number, val: string) => { this.editSensitivity = val; });
        }.width('100%');
        Row({ space: 6 }) {
          Button('保存为新版本', { type: ButtonType.Normal }).height(34).fontSize(14).borderRadius(6)
            .fontColor(Color.White).backgroundColor($r('app.color.wb_blue')).padding({ left: 10, right: 10 })
            .onClick(() => this.saveEdit(item));
          Button('取消', { type: ButtonType.Normal }).height(34).fontSize(14).borderRadius(6)
            .fontColor($r('app.color.wb_text')).backgroundColor($r('app.color.wb_hover')).padding({ left: 10, right: 10 })
            .onClick(() => { this.editingId = ''; });
        }
      } else {
        Text(item.statement).fontSize(15).lineHeight(24).fontColor($r('app.color.wb_text'))
          .copyOption(CopyOptions.LocalDevice);
        Text('作用域：' + item.scope + (item.updatedAtMs ? ' · 更新于 ' + formatTimestamp(item.updatedAtMs) : '') +
          (item.expiresAtMs ? ' · 有效期至 ' + formatTimestamp(item.expiresAtMs) : ''))
          .fontSize(13).fontColor($r('app.color.wb_muted'));
        Flex({ wrap: FlexWrap.Wrap }) {
          Button('修改这条内容', { type: ButtonType.Normal }).height(32).fontSize(13).borderRadius(5)
            .padding({ left: 8, right: 8 }).margin({ right: 6, bottom: 4 })
            .fontColor($r('app.color.wb_text')).backgroundColor($r('app.color.wb_canvas'))
            .border({ width: 1, color: $r('app.color.wb_border') })
            .onClick(() => this.startEdit(item));
          Button(item.status === 'ACTIVE' ? '停止使用' : '重新启用', { type: ButtonType.Normal })
            .height(32).fontSize(13).borderRadius(5).padding({ left: 8, right: 8 }).margin({ right: 6, bottom: 4 })
            .fontColor($r('app.color.wb_text')).backgroundColor($r('app.color.wb_canvas'))
            .border({ width: 1, color: $r('app.color.wb_border') })
            .onClick(() => this.toggleStatus(item));
          Button('删除记录', { type: ButtonType.Normal }).height(32).fontSize(13).borderRadius(5)
            .padding({ left: 8, right: 8 }).margin({ bottom: 4 })
            .fontColor($r('app.color.wb_red')).backgroundColor($r('app.color.wb_canvas'))
            .border({ width: 1, color: $r('app.color.wb_border') })
            .onClick(() => this.deleteExperience(item.id));
        }
      }
    }.width('100%').alignItems(HorizontalAlign.Start).padding(10)
      .backgroundColor($r('app.color.wb_surface'))
      .border({ width: 1, color: $r('app.color.wb_border'), radius: 8 });
  }

  build() {
    Column({ space: 12 }) {
      Column({ space: 8 }) {
        Row() {
          Text('自定义指令（已同步至设置 → 个性化）').fontSize(17).fontWeight(FontWeight.Medium)
            .fontColor($r('app.color.wb_text')).layoutWeight(1);
          Button('前往设置', { type: ButtonType.Normal }).height(32).fontSize(13).borderRadius(6)
            .padding({ left: 10, right: 10 }).fontColor($r('app.color.wb_accent_text'))
            .backgroundColor($r('app.color.wb_selected'))
            .onClick(() => this.onOpenSettingsPersonalization());
        }.width('100%');
        TextArea({ text: this.draftInstructions, placeholder: '例如：每次回复都使用中文；先给结论，再解释原因。' })
          .height(76).maxLength(8000).fontSize(15).fontColor($r('app.color.wb_text'))
          .backgroundColor($r('app.color.wb_surface')).border({ width: 1, color: $r('app.color.wb_border'), radius: 6 })
          .onChange((value: string) => { this.draftInstructions = value; });
        Button('保存指令', { type: ButtonType.Normal }).height(36).fontSize(14).borderRadius(6)
          .padding({ left: 12, right: 12 }).fontColor(Color.White).backgroundColor($r('app.color.wb_blue'))
          .enabled(this.draftInstructions !== this.instructions)
          .onClick(() => this.onInstructions(this.draftInstructions));
      }.width('100%').alignItems(HorizontalAlign.Start).padding(12)
        .backgroundColor($r('app.color.wb_surface')).border({ width: 1, color: $r('app.color.wb_border'), radius: 8 });

      Column({ space: 8 }) {
        Text('新增项目技能或长期记忆').fontSize(17).fontWeight(FontWeight.Medium).fontColor($r('app.color.wb_text'));
        Row({ space: 8 }) {
          Select([{ value: '长期记忆（跨项目）' }, { value: '项目技能（当前项目）' }])
            .value(this.newKind === 'SKILL' ? '项目技能（当前项目）' : '长期记忆（跨项目）')
            .onSelect((index: number) => {
              this.newKind = index === 1 ? 'SKILL' : 'MEMORY';
              this.newScope = index === 1 ? this.currentProjectName : 'global';
            });
          TextInput({ text: this.newScope, placeholder: '作用域（如 global 或项目名）' })
            .height(40).layoutWeight(1).fontSize(14)
            .onChange((val: string) => { this.newScope = val; });
        }.width('100%');
        TextArea({ text: this.newStatement, placeholder: '记录项目约定、工作流或跨项目偏好（将自动注入任务上下文）' })
          .height(64).maxLength(2000).fontSize(15).fontColor($r('app.color.wb_text'))
          .backgroundColor($r('app.color.wb_canvas')).border({ width: 1, color: $r('app.color.wb_border'), radius: 6 })
          .onChange((val: string) => { this.newStatement = val; });
        Button(this.newKind === 'SKILL' ? '添加项目技能' : '添加长期记忆', { type: ButtonType.Normal })
          .height(36).fontSize(14).borderRadius(6).padding({ left: 12, right: 12 })
          .fontColor(Color.White).backgroundColor($r('app.color.wb_blue'))
          .enabled(this.newStatement.trim().length > 0)
          .onClick(() => this.addExperience());
      }.width('100%').alignItems(HorizontalAlign.Start).padding(12)
        .backgroundColor($r('app.color.wb_surface')).border({ width: 1, color: $r('app.color.wb_border'), radius: 8 });

      Text('项目技能（' + this.activeByKind('SKILL').length + ' 条已生效）')
        .fontSize(17).fontWeight(FontWeight.Medium).fontColor($r('app.color.wb_text'));
      if (this.activeByKind('SKILL').length === 0) {
        Text('暂无生效的项目技能。').fontSize(14).fontColor($r('app.color.wb_muted'));
      } else {
        ForEach(this.activeByKind('SKILL'), (item: StoredExperience) => {
          this.experienceCard(item);
        }, (item: StoredExperience) => item.id + '-' + item.version + '-' + item.status);
      }

      Text('长期记忆（' + this.activeByKind('MEMORY').length + ' 条已生效）')
        .fontSize(17).fontWeight(FontWeight.Medium).fontColor($r('app.color.wb_text'));
      if (this.activeByKind('MEMORY').length === 0 && this.memories.length === 0) {
        Text('暂无生效的长期记忆。').fontSize(14).fontColor($r('app.color.wb_muted'));
      } else {
        ForEach(this.activeByKind('MEMORY'), (item: StoredExperience) => {
          this.experienceCard(item);
        }, (item: StoredExperience) => item.id + '-' + item.version + '-' + item.status);
        ForEach(this.memories, (legacy: string) => {
          Row({ space: 6 }) {
            Text(legacy).layoutWeight(1).fontSize(15).fontColor($r('app.color.wb_text')).copyOption(CopyOptions.LocalDevice);
            Button('移除', { type: ButtonType.Normal }).fontSize(13).height(32).borderRadius(5)
              .padding({ left: 8, right: 8 }).fontColor($r('app.color.wb_secondary')).backgroundColor($r('app.color.wb_hover'))
              .onClick(() => this.onChangeList(false, this.memories.filter((v: string) => v !== legacy)));
          }.width('100%').padding(8).backgroundColor($r('app.color.wb_surface'))
            .border({ width: 1, color: $r('app.color.wb_soft_border'), radius: 6 });
        }, (legacy: string) => 'legacy-' + legacy);
      }

      if (this.retiredItems().length > 0) {
        Row() {
          Text('已停用 / 不收录记录（' + this.retiredItems().length + ' 条）')
            .fontSize(15).fontWeight(FontWeight.Medium).fontColor($r('app.color.wb_secondary')).layoutWeight(1);
          Text(this.showRetired ? '收起' : '展开').fontSize(14).fontColor($r('app.color.wb_accent_text'));
        }.width('100%').onClick(() => { this.showRetired = !this.showRetired; });
        if (this.showRetired) {
          ForEach(this.retiredItems(), (item: StoredExperience) => {
            this.experienceCard(item);
          }, (item: StoredExperience) => 'ret-' + item.id + '-' + item.status);
        }
      }

      Divider().color($r('app.color.wb_border'));
      Column({ space: 8 }) {
        Row({ space: 8 }) {
          Column({ space: 2 }) {
            Text('后台整理（Dream Maintenance）').fontSize(17).fontWeight(FontWeight.Medium).fontColor($r('app.color.wb_text'));
            Text(this.dreamAutoEnabled ? '自动整理已开启 · 合并重复记忆并归档低效条目' : '自动整理已暂停')
              .fontSize(14).fontColor($r('app.color.wb_secondary'));
          }.alignItems(HorizontalAlign.Start).layoutWeight(1);
          Button('整理一次', { type: ButtonType.Normal }).height(36).fontSize(14).borderRadius(6)
            .padding({ left: 10, right: 10 }).fontColor(Color.White).backgroundColor($r('app.color.wb_blue'))
            .onClick(() => this.onRunDream());
          Button(this.dreamAutoEnabled ? '暂停自动整理' : '开启自动整理', { type: ButtonType.Normal })
            .height(36).fontSize(14).borderRadius(6).padding({ left: 10, right: 10 })
            .fontColor($r('app.color.wb_text')).backgroundColor($r('app.color.wb_canvas'))
            .border({ width: 1, color: $r('app.color.wb_border') })
            .onClick(() => this.onToggleDreamAuto(!this.dreamAutoEnabled));
        }.width('100%');
        if (this.pendingItems().length > 0) {
          Text('待审核候选与冲突裁决（' + this.pendingItems().length + ' 条）')
            .fontSize(14).fontWeight(FontWeight.Medium).fontColor($r('app.color.wb_amber'));
          ForEach(this.pendingItems(), (item: StoredExperience) => {
            Column({ space: 4 }) {
              Text((item.status === 'CONFLICT' ? '检测到记忆冲突 · ' : '待审核候选 · ') + item.scope)
                .fontSize(12).fontColor($r('app.color.wb_amber'));
              Text(item.statement).fontSize(14).fontColor($r('app.color.wb_text'));
              Row({ space: 6 }) {
                Button(item.status === 'CONFLICT' ? '采纳并替换旧条目' : '批准启用', { type: ButtonType.Normal })
                  .height(30).fontSize(12).borderRadius(5).padding({ left: 8, right: 8 })
                  .fontColor(Color.White).backgroundColor($r('app.color.wb_blue'))
                  .onClick(() => this.approvePending(item));
                Button('驳回删除', { type: ButtonType.Normal })
                  .height(30).fontSize(12).borderRadius(5).padding({ left: 8, right: 8 })
                  .fontColor($r('app.color.wb_red')).backgroundColor($r('app.color.wb_canvas'))
                  .border({ width: 1, color: $r('app.color.wb_border') })
                  .onClick(() => this.deleteExperience(item.id));
              }
            }.width('100%').alignItems(HorizontalAlign.Start).padding(8)
              .backgroundColor($r('app.color.wb_warning_bg')).borderRadius(6);
          }, (item: StoredExperience) => 'pend-' + item.id + '-' + item.status);
        }
        if (this.dreamRuns.length > 0) {
          ForEach(this.dreamRuns.slice(0, 6), (run: DreamRunRecord) => {
            Row({ space: 8 }) {
              Text(run.status === 'COMPLETE' ? '已完成' : run.status)
                .fontSize(13).fontColor($r('app.color.wb_green'));
              Text(run.summary).fontSize(14).fontColor($r('app.color.wb_text')).layoutWeight(1);
              Text(formatTimestamp(run.createdAtMs)).fontSize(12).fontColor($r('app.color.wb_muted'));
            }.width('100%').padding(6).backgroundColor($r('app.color.wb_canvas')).borderRadius(6);
          }, (run: DreamRunRecord) => run.id);
        }
      }.width('100%').alignItems(HorizontalAlign.Start).padding(12)
        .backgroundColor($r('app.color.wb_surface')).border({ width: 1, color: $r('app.color.wb_border'), radius: 8 });

      Divider().color($r('app.color.wb_border'));
      Column({ space: 8 }) {
        Row({ space: 8 }) {
          Text('专家委员会（Expert Council · ' + this.councils.length + '）')
            .fontSize(17).fontWeight(FontWeight.Medium).fontColor($r('app.color.wb_text')).layoutWeight(1);
          Button(this.councilFormOpen ? '收起' : '+ 新建专家团', { type: ButtonType.Normal })
            .height(32).fontSize(13).borderRadius(6).padding({ left: 10, right: 10 })
            .fontColor($r('app.color.wb_accent_text')).backgroundColor($r('app.color.wb_selected'))
            .onClick(() => { this.councilFormOpen = !this.councilFormOpen; });
        }.width('100%');
        if (this.councilFormOpen) {
          Column({ space: 6 }) {
            TextInput({ text: this.councilId, placeholder: '标识（小写字母/数字/连字符，如 harmony-arch）' }).height(38).fontSize(13)
              .onChange((v: string) => { this.councilId = v; });
            TextInput({ text: this.councilName, placeholder: '专家团名称' }).height(38).fontSize(13)
              .onChange((v: string) => { this.councilName = v; });
            TextInput({ text: this.councilDesc, placeholder: '简短说明' }).height(36).fontSize(13)
              .onChange((v: string) => { this.councilDesc = v; });
            TextInput({ text: this.councilMatches, placeholder: '自动触发词（逗号分隔，也可用 $标识 调用）' }).height(36).fontSize(13)
              .onChange((v: string) => { this.councilMatches = v; });
            TextInput({ text: this.expert1Name, placeholder: '专家 1 名称' }).height(36).fontSize(13)
              .onChange((v: string) => { this.expert1Name = v; });
            TextInput({ text: this.expert1Lens, placeholder: '专家 1 评审视角' }).height(36).fontSize(13)
              .onChange((v: string) => { this.expert1Lens = v; });
            TextInput({ text: this.expert2Name, placeholder: '专家 2 名称' }).height(36).fontSize(13)
              .onChange((v: string) => { this.expert2Name = v; });
            TextInput({ text: this.expert2Lens, placeholder: '专家 2 评审视角' }).height(36).fontSize(13)
              .onChange((v: string) => { this.expert2Lens = v; });
            if (this.councilError) {
              Text(this.councilError).fontSize(12).fontColor($r('app.color.wb_red'));
            }
            Row({ space: 6 }) {
              Button('保存专家团', { type: ButtonType.Normal }).height(34).fontSize(13).borderRadius(6)
                .padding({ left: 10, right: 10 }).fontColor(Color.White).backgroundColor($r('app.color.wb_blue'))
                .onClick(() => { this.submitCouncil(); });
              Button(this.councilRounds === 2 ? '2 轮交叉质疑' : '1 轮快速会诊', { type: ButtonType.Normal })
                .height(34).fontSize(13).borderRadius(6).padding({ left: 10, right: 10 })
                .fontColor($r('app.color.wb_text')).backgroundColor($r('app.color.wb_canvas'))
                .border({ width: 1, color: $r('app.color.wb_border') })
                .onClick(() => { this.councilRounds = this.councilRounds === 2 ? 1 : 2; });
            }
          }.width('100%').alignItems(HorizontalAlign.Start).padding(10)
            .backgroundColor($r('app.color.wb_canvas')).borderRadius(6);
        }
        ForEach(this.councils, (c: CouncilDefinition) => {
          Row({ space: 8 }) {
            Column({ space: 2 }) {
              Text(c.name + ' ($' + c.id + ' · ' + c.experts.length + ' 位专家)')
                .fontSize(14).fontWeight(FontWeight.Medium).fontColor($r('app.color.wb_text'));
              Text(c.description).fontSize(12).fontColor($r('app.color.wb_muted')).maxLines(2);
            }.alignItems(HorizontalAlign.Start).layoutWeight(1);
            Button('调用', { type: ButtonType.Normal }).height(30).fontSize(12).borderRadius(5)
              .padding({ left: 8, right: 8 }).fontColor(Color.White).backgroundColor($r('app.color.wb_blue'))
              .onClick(() => this.onUseSkill('$' + c.id + ' 请对以下方案进行评审：'));
            if (c.source === 'user') {
              Button('删除', { type: ButtonType.Normal }).height(30).fontSize(12).borderRadius(5)
                .padding({ left: 8, right: 8 }).fontColor($r('app.color.wb_red'))
                .backgroundColor($r('app.color.wb_canvas')).border({ width: 1, color: $r('app.color.wb_border') })
                .onClick(() => { this.onDeleteCouncil(c.id); });
            }
          }.width('100%').padding(8).backgroundColor($r('app.color.wb_surface'))
            .border({ width: 1, color: $r('app.color.wb_soft_border'), radius: 6 });
        }, (c: CouncilDefinition) => c.id + ':' + (c.updatedAtMs ?? 0));
      }.width('100%').alignItems(HorizontalAlign.Start).padding(12)
        .backgroundColor($r('app.color.wb_surface')).border({ width: 1, color: $r('app.color.wb_border'), radius: 8 });

      if (this.localSkills.length > 0) {
        Divider().color($r('app.color.wb_border'));
        Text('已创建 / 导入的本地技能（SKILL.md · ' + this.localSkills.length + '）')
          .fontSize(17).fontWeight(FontWeight.Medium).fontColor($r('app.color.wb_text'));
        ForEach(this.localSkills, (sk: LocalSkill) => {
          Row({ space: 6 }) {
            Column({ space: 2 }) {
              Text(sk.name).fontSize(14).fontWeight(FontWeight.Medium).fontColor($r('app.color.wb_text'));
              Text(sk.description).fontSize(12).fontColor($r('app.color.wb_muted')).maxLines(2);
            }.alignItems(HorizontalAlign.Start).layoutWeight(1);
            Button('使用', { type: ButtonType.Normal }).fontSize(12).height(30).borderRadius(5)
              .padding({ left: 8, right: 8 }).fontColor(Color.White).backgroundColor($r('app.color.wb_blue'))
              .onClick(() => this.onUseSkill('请遵循技能 ' + sk.name + '：' + sk.description));
            Button('移除', { type: ButtonType.Normal }).fontSize(12).height(30).borderRadius(5)
              .padding({ left: 8, right: 8 }).fontColor($r('app.color.wb_secondary')).backgroundColor($r('app.color.wb_hover'))
              .onClick(() => this.onDeleteLocalSkill(sk.name));
          }.width('100%').padding(8).backgroundColor($r('app.color.wb_surface'))
            .border({ width: 1, color: $r('app.color.wb_soft_border'), radius: 6 });
        }, (sk: LocalSkill) => 'lsk-' + sk.name);
      }

      Divider().color($r('app.color.wb_border'));
      Text('常用任务提示').fontSize(17).fontWeight(FontWeight.Medium).fontColor($r('app.color.wb_text'));
      Text('选用后会填入任务输入框。').fontSize(14).fontColor($r('app.color.wb_secondary'));
      ForEach(this.skills, (item: string) => {
        Row({ space: 6 }) {
          Text(item).layoutWeight(1).fontSize(15).fontColor($r('app.color.wb_text')).copyOption(CopyOptions.LocalDevice);
          Button('使用', { type: ButtonType.Normal }).fontSize(13).height(32).borderRadius(5)
            .padding({ left: 8, right: 8 }).fontColor(Color.White).backgroundColor($r('app.color.wb_blue'))
            .onClick(() => this.onUseSkill(item));
          Button('移除', { type: ButtonType.Normal }).fontSize(13).height(32).borderRadius(5)
            .padding({ left: 8, right: 8 }).fontColor($r('app.color.wb_secondary')).backgroundColor($r('app.color.wb_hover'))
            .onClick(() => this.onChangeList(true, this.skills.filter((value: string) => value !== item)));
        }.width('100%').padding(8).backgroundColor($r('app.color.wb_surface'))
          .border({ width: 1, color: $r('app.color.wb_soft_border'), radius: 6 });
      }, (item: string) => 'prompt-' + item);
      TextArea({ text: this.newSkillPrompt, placeholder: '输入可复用的任务提示' })
        .fontSize(15).height(58).maxLength(2000).fontColor($r('app.color.wb_text'))
        .backgroundColor($r('app.color.wb_surface')).border({ width: 1, color: $r('app.color.wb_border'), radius: 6 })
        .onChange((text: string) => { this.newSkillPrompt = text; });
      Button('添加提示', { type: ButtonType.Normal }).height(36).fontSize(14).borderRadius(6)
        .padding({ left: 12, right: 12 }).fontColor(Color.White).backgroundColor($r('app.color.wb_blue'))
        .enabled(this.newSkillPrompt.trim().length > 0)
        .onClick(() => {
          const value = this.newSkillPrompt.trim();
          if (!this.skills.includes(value)) { this.onChangeList(true, this.skills.concat([value])); }
          this.newSkillPrompt = '';
        });
    }.width('100%').alignItems(HorizontalAlign.Start);
  }
}
