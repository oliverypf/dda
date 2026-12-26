import { ACCESS_MODE_FULL_ACCESS, ACCESS_MODE_REQUIRE_APPROVAL, TaskBudget } from '@dda/workbench-shared';
import { StoredProject } from '../services/WorkbenchStore';

@Component
export struct AccessModeSheet {
  @Prop currentMode: string = ACCESS_MODE_REQUIRE_APPROVAL;
  @State private confirmFullOpen: boolean = false;
  @State private riskChecked: boolean = false;
  onSelectMode: (nextMode: string) => void = () => {};
  onClose: () => void = () => {};

  build() {
    Column({ space: 12 }) {
      Row() {
        Text('当前设备的访问权限').fontSize(20).fontWeight(FontWeight.Bold).fontColor($r('app.color.wb_text')).layoutWeight(1);
        Button('关闭', { type: ButtonType.Normal }).height(34).fontSize(14).borderRadius(6)
          .padding({ left: 10, right: 10 }).fontColor($r('app.color.wb_secondary')).backgroundColor($r('app.color.wb_hover'))
          .onClick(() => this.onClose());
      }.width('100%');

      if (!this.confirmFullOpen) {
        Row({ space: 10 }) {
          Column({ space: 3 }) {
            Text(this.currentMode === ACCESS_MODE_FULL_ACCESS ? '允许完全访问（已开启）' : '逐项确认（默认）')
              .fontSize(16).fontWeight(FontWeight.Medium).fontColor($r('app.color.wb_text'));
            Text(this.currentMode === ACCESS_MODE_FULL_ACCESS ?
              '工作区内的文件读写与受控命令将自动放行，不再逐项弹窗审批。' :
              '所有写入、删除和项目命令均需在对话中经你核对后批准一次。')
              .fontSize(14).fontColor($r('app.color.wb_secondary'));
          }.alignItems(HorizontalAlign.Start).layoutWeight(1);
          Toggle({ type: ToggleType.Switch, isOn: this.currentMode === ACCESS_MODE_FULL_ACCESS })
            .onChange((isOn: boolean) => {
              if (!isOn) {
                this.onSelectMode(ACCESS_MODE_REQUIRE_APPROVAL);
                this.onClose();
              } else {
                this.riskChecked = false;
                this.confirmFullOpen = true;
              }
            });
        }.width('100%').padding(12).backgroundColor($r('app.color.wb_canvas'))
          .border({ width: 1, color: $r('app.color.wb_border'), radius: 8 });
      } else {
        Column({ space: 10 }) {
          Text('确认允许完全访问？').fontSize(18).fontWeight(FontWeight.Bold).fontColor($r('app.color.wb_amber'));
          Text('开启后，Agent 将在当前设备工作区内自动执行以下操作，不再逐项弹窗确认：')
            .fontSize(14).fontColor($r('app.color.wb_secondary'));
          Column({ space: 6 }) {
            Text('• 文件操作：创建、修改、重命名与删除项目内文件').fontSize(14).fontColor($r('app.color.wb_text'));
            Text('• 终端命令：自动运行受控项目命令与代码校验').fontSize(14).fontColor($r('app.color.wb_text'));
            Text('• 访问互联网：向已配置的模型与决策服务发送项目内容').fontSize(14).fontColor($r('app.color.wb_text'));
          }.width('100%').alignItems(HorizontalAlign.Start).padding(10)
            .backgroundColor($r('app.color.wb_warning_bg'))
            .border({ width: 1, color: $r('app.color.wb_amber'), radius: 6 });
          Text('安全边界提示：完全访问不是系统沙箱，请确认当前项目数据可安全由模型自动修改。')
            .fontSize(13).fontColor($r('app.color.wb_secondary'));
          Row({ space: 8 }) {
            Checkbox({ name: 'risk', group: 'access-risk' })
              .select(this.riskChecked)
              .onChange((val: boolean) => { this.riskChecked = val; });
            Text('我已了解风险，并对自己的数据安全负责').fontSize(14).fontColor($r('app.color.wb_text')).layoutWeight(1);
          }.width('100%');
          Row({ space: 8 }) {
            Button('取消', { type: ButtonType.Normal }).height(40).layoutWeight(1).fontSize(14).borderRadius(6)
              .fontColor($r('app.color.wb_text')).backgroundColor($r('app.color.wb_surface'))
              .border({ width: 1, color: $r('app.color.wb_border') })
              .onClick(() => { this.confirmFullOpen = false; });
            Button('允许完全访问', { type: ButtonType.Normal }).height(40).layoutWeight(1).fontSize(14).borderRadius(6)
              .fontColor(Color.White).backgroundColor($r('app.color.wb_amber'))
              .enabled(this.riskChecked)
              .onClick(() => {
                this.onSelectMode(ACCESS_MODE_FULL_ACCESS);
                this.onClose();
              });
          }.width('100%');
        }.width('100%').alignItems(HorizontalAlign.Start);
      }
    }.width('100%').padding(20).alignItems(HorizontalAlign.Start).backgroundColor($r('app.color.wb_surface'));
  }
}

@Component
export struct ProjectPickerSheet {
  @Prop projects: StoredProject[] = [];
  @Prop currentProjectId: string = 'default';
  @Prop lastProjectId: string = 'default';
  @Prop mode: string = 'switch';
  onSelectProject: (id: string) => void = () => {};
  onRequestAddProject: () => void = () => {};
  onClose: () => void = () => {};

  private preferredProject(): StoredProject | undefined {
    if (!this.lastProjectId || this.lastProjectId === '__projectless__') {
      return undefined;
    }
    return this.projects.find((proj: StoredProject) => proj.id === this.lastProjectId);
  }

  private otherProjects(): StoredProject[] {
    const preferred = this.preferredProject();
    if (!preferred) { return this.projects; }
    return this.projects.filter((proj: StoredProject) => proj.id !== preferred.id);
  }

  build() {
    Scroll() {
      this.projectChoices();
    }.width('100%').constraintSize({ maxHeight: 580 }).scrollBar(BarState.Auto);
  }

  @Builder
  private projectChoices() {
    Column({ space: 12 }) {
      Row({ space: 8 }) {
        Column({ space: 2 }) {
          Text(this.mode === 'new-task' ? '新建会话' : '切换项目')
            .fontSize(13).fontWeight(FontWeight.Medium).fontColor($r('app.color.wb_accent_text'));
          Text('选择项目').fontSize(20).fontWeight(FontWeight.Bold).fontColor($r('app.color.wb_text'));
          Text(this.mode === 'new-task' ?
            '会话会归入所选项目。下次新建任务会默认沿用本次选择。' :
            '选择要切换的工作区项目，或添加新项目。')
            .fontSize(14).fontColor($r('app.color.wb_secondary'));
        }.alignItems(HorizontalAlign.Start).layoutWeight(1);
        Button('关闭', { type: ButtonType.Normal }).height(34).fontSize(14).borderRadius(6)
          .padding({ left: 10, right: 10 }).fontColor($r('app.color.wb_secondary')).backgroundColor($r('app.color.wb_hover'))
          .onClick(() => this.onClose());
      }.width('100%').alignItems(VerticalAlign.Top);

      if (this.preferredProject()) {
        Button({ type: ButtonType.Normal }) {
          Row({ space: 8 }) {
            Column({ space: 2 }) {
              Text('继续使用 ' + this.preferredProject()!.name)
                .fontSize(15).fontWeight(FontWeight.Medium).fontColor($r('app.color.wb_text'))
                .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis });
              if (this.preferredProject()!.sourcePath) {
                Text(this.preferredProject()!.sourcePath!)
                  .fontSize(13).fontColor($r('app.color.wb_muted'))
                  .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis });
              }
            }.alignItems(HorizontalAlign.Start).layoutWeight(1);
            Text('上次使用').fontSize(13).fontColor($r('app.color.wb_accent_text'));
            if (this.preferredProject()!.id === this.currentProjectId) {
              Text('当前').fontSize(13).fontColor($r('app.color.wb_green'));
            }
          }.width('100%');
        }.width('100%').constraintSize({ minHeight: 44 }).padding({ left: 12, right: 12, top: 8, bottom: 8 }).borderRadius(8)
          .backgroundColor($r('app.color.wb_selected'))
          .border({ width: 1, color: $r('app.color.wb_blue') })
          .onClick(() => { this.onSelectProject(this.preferredProject()!.id); this.onClose(); });
      }

      Text('已保存项目').fontSize(14).fontWeight(FontWeight.Medium).fontColor($r('app.color.wb_secondary'));

      Scroll() {
        Column({ space: 6 }) {
          if (this.otherProjects().length === 0 && !this.preferredProject()) {
            Text('还没有保存的项目').fontSize(14).fontColor($r('app.color.wb_muted')).padding({ top: 6, bottom: 6 });
          } else {
            ForEach(this.otherProjects(), (proj: StoredProject) => {
              Button({ type: ButtonType.Normal }) {
                Row({ space: 8 }) {
                  Column({ space: 2 }) {
                    Text(proj.name).fontSize(15).fontWeight(FontWeight.Medium).fontColor($r('app.color.wb_text'))
                      .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis });
                    if (proj.sourcePath) {
                      Text(proj.sourcePath).fontSize(13).fontColor($r('app.color.wb_muted'))
                        .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis });
                    }
                  }.alignItems(HorizontalAlign.Start).layoutWeight(1);
                  if (proj.id === this.currentProjectId) {
                    Text('当前').fontSize(13).fontColor($r('app.color.wb_green'));
                  }
                }.width('100%');
              }.width('100%').constraintSize({ minHeight: 42 }).padding({ left: 12, right: 12, top: 8, bottom: 8 }).borderRadius(6)
                .backgroundColor(proj.id === this.currentProjectId ? $r('app.color.wb_selected') : $r('app.color.wb_canvas'))
                .border({ width: 1, color: proj.id === this.currentProjectId ? $r('app.color.wb_blue') : $r('app.color.wb_border') })
                .onClick(() => { this.onSelectProject(proj.id); this.onClose(); });
            }, (proj: StoredProject) => proj.id);
          }
        }.width('100%').alignItems(HorizontalAlign.Start);
      }.width('100%').constraintSize({ maxHeight: 220 }).scrollBar(BarState.Auto)
        .nestedScroll({ scrollForward: NestedScrollMode.SELF_FIRST, scrollBackward: NestedScrollMode.SELF_FIRST });

      Divider().color($r('app.color.wb_border'));

      Column({ space: 6 }) {
        Button({ type: ButtonType.Normal }) {
          Row({ space: 8 }) {
            Text('+').fontSize(18).fontWeight(FontWeight.Bold).fontColor($r('app.color.wb_blue'));
            Column({ space: 2 }) {
              Text('添加项目').fontSize(15).fontWeight(FontWeight.Medium).fontColor($r('app.color.wb_text'));
              Text('选择文件夹或新建本地工作区项目').fontSize(13).fontColor($r('app.color.wb_secondary'));
            }.alignItems(HorizontalAlign.Start).layoutWeight(1);
          }.width('100%');
        }.width('100%').constraintSize({ minHeight: 44 }).padding({ left: 12, right: 12, top: 8, bottom: 8 }).borderRadius(6)
          .backgroundColor($r('app.color.wb_canvas')).border({ width: 1, color: $r('app.color.wb_border') })
          .onClick(() => { this.onRequestAddProject(); });

        Button({ type: ButtonType.Normal }) {
          Row({ space: 8 }) {
            Column({ space: 2 }) {
              Text('不选择项目').fontSize(15).fontWeight(FontWeight.Medium).fontColor($r('app.color.wb_secondary'));
              Text('创建未绑定项目的会话').fontSize(13).fontColor($r('app.color.wb_muted'));
            }.alignItems(HorizontalAlign.Start).layoutWeight(1);
            if (this.lastProjectId === '__projectless__') {
              Text('上次使用').fontSize(13).fontColor($r('app.color.wb_accent_text'));
            }
            if (this.currentProjectId === '__projectless__') {
              Text('当前').fontSize(13).fontColor($r('app.color.wb_green'));
            }
          }.width('100%');
        }.width('100%').constraintSize({ minHeight: 42 }).padding({ left: 12, right: 12, top: 8, bottom: 8 }).borderRadius(6)
          .backgroundColor(this.currentProjectId === '__projectless__' ? $r('app.color.wb_selected') : $r('app.color.wb_canvas'))
          .border({ width: 1, color: this.currentProjectId === '__projectless__' ? $r('app.color.wb_blue') : $r('app.color.wb_soft_border') })
          .onClick(() => { this.onSelectProject('__projectless__'); this.onClose(); });
      }.width('100%');
    }.width('100%').padding(20).alignItems(HorizontalAlign.Start).backgroundColor($r('app.color.wb_surface'));
  }
}

@Component
export struct NewProjectSheet {
  @Prop existingNames: string[] = [];
  @Prop busy: boolean = false;
  @Prop errorText: string = '';
  @Prop folderSelectionSupported: boolean = false;
  @Prop selectedFolderPath: string = '';
  @Prop @Watch('onSuggestedNameChanged') suggestedFolderName: string = '';
  @State private draftName: string = '';
  @State private localError: string = '';
  onPickFolder: () => void = () => {};
  onClearFolder: () => void = () => {};
  onSubmitProject: (name: string) => void = () => {};
  onClose: () => void = () => {};

  aboutToAppear(): void {
    if (this.suggestedFolderName && !this.draftName.trim()) {
      this.draftName = this.suggestedFolderName;
    }
  }

  private onSuggestedNameChanged(): void {
    if (this.suggestedFolderName) {
      this.draftName = this.suggestedFolderName;
      this.localError = '';
    }
  }

  private submitName(rawName: string): void {
    if (this.busy) { return; }
    const clean = rawName.trim().slice(0, 80);
    if (!clean) {
      this.localError = this.suggestedFolderName ?
        '请输入项目名称，或点击“使用文件夹名”。' :
        '请输入项目名称。';
      return;
    }
    if (this.existingNames.includes(clean)) {
      this.localError = '已有同名项目，请换一个名称。';
      return;
    }
    this.localError = '';
    this.onSubmitProject(clean);
  }

  build() {
    Scroll() {
      Column({ space: 12 }) {
        Row({ space: 8 }) {
          Column({ space: 2 }) {
            Text('新建项目').fontSize(13).fontWeight(FontWeight.Medium).fontColor($r('app.color.wb_accent_text'));
            Text('给项目起个名字').fontSize(20).fontWeight(FontWeight.Bold).fontColor($r('app.color.wb_text'));
          }.alignItems(HorizontalAlign.Start).layoutWeight(1);
          Button('关闭', { type: ButtonType.Normal }).height(34).fontSize(14).borderRadius(6)
            .padding({ left: 10, right: 10 }).fontColor($r('app.color.wb_secondary')).backgroundColor($r('app.color.wb_hover'))
            .enabled(!this.busy)
            .onClick(() => this.onClose());
        }.width('100%').alignItems(VerticalAlign.Top);

        Text('这个名称只用于 dda 中识别项目，不会修改系统文件夹名称。')
          .fontSize(14).fontColor($r('app.color.wb_secondary'));

        Column({ space: 6 }) {
          Text('项目名称').fontSize(14).fontWeight(FontWeight.Medium).fontColor($r('app.color.wb_text'));
          TextInput({ text: this.draftName, placeholder: '例如：我的 Agent 项目' })
            .height(42).width('100%').fontSize(15).maxLength(80).enabled(!this.busy)
            .backgroundColor($r('app.color.wb_canvas'))
            .border({ width: 1, color: (this.localError || this.errorText) ? $r('app.color.wb_red') : $r('app.color.wb_border'), radius: 6 })
            .onChange((val: string) => {
              this.draftName = val;
              if (this.localError) { this.localError = ''; }
            })
            .onSubmit(() => { this.submitName(this.draftName); });
        }.width('100%').alignItems(HorizontalAlign.Start);

        Column({ space: 6 }) {
          Text('项目目录（可选）').fontSize(14).fontWeight(FontWeight.Medium).fontColor($r('app.color.wb_text'));
          if (!this.folderSelectionSupported) {
            Text('此设备不支持选择整个文件夹。保存后可在“项目文件”中导入文件副本。')
              .fontSize(14).fontColor($r('app.color.wb_secondary'));
          } else if (this.selectedFolderPath) {
            Column({ space: 6 }) {
              Text(this.selectedFolderPath)
                .fontSize(14).fontColor($r('app.color.wb_text')).maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis });
              Row({ space: 8 }) {
                Button('更换文件夹', { type: ButtonType.Normal }).height(34).fontSize(14).borderRadius(6)
                  .padding({ left: 10, right: 10 }).fontColor($r('app.color.wb_text')).backgroundColor($r('app.color.wb_surface'))
                  .border({ width: 1, color: $r('app.color.wb_border') })
                  .enabled(!this.busy)
                  .onClick(() => this.onPickFolder());
                Button('取消关联', { type: ButtonType.Normal }).height(34).fontSize(14).borderRadius(6)
                  .padding({ left: 10, right: 10 }).fontColor($r('app.color.wb_secondary')).backgroundColor($r('app.color.wb_hover'))
                  .enabled(!this.busy)
                  .onClick(() => this.onClearFolder());
              }
            }.width('100%').alignItems(HorizontalAlign.Start).padding(10)
              .backgroundColor($r('app.color.wb_canvas')).border({ width: 1, color: $r('app.color.wb_border'), radius: 6 });
          } else {
            Row({ space: 8 }) {
              Button('选择文件夹', { type: ButtonType.Normal }).height(38).fontSize(14).borderRadius(6)
                .padding({ left: 12, right: 12 }).fontColor($r('app.color.wb_text')).backgroundColor($r('app.color.wb_canvas'))
                .border({ width: 1, color: $r('app.color.wb_border') })
                .enabled(!this.busy)
                .onClick(() => this.onPickFolder());
              Text('不选则创建空白本地工作区，稍后可导入文件')
                .fontSize(13).fontColor($r('app.color.wb_muted')).layoutWeight(1);
            }.width('100%').alignItems(VerticalAlign.Center);
          }
        }.width('100%').alignItems(HorizontalAlign.Start);

        if (this.localError || this.errorText) {
          Text(this.localError || this.errorText)
            .fontSize(14).fontColor($r('app.color.wb_red')).width('100%');
        }

        if (this.busy) {
          Text('正在创建项目…').fontSize(14).fontColor($r('app.color.wb_accent_text')).width('100%');
        }

        Row({ space: 8 }) {
          Button('取消', { type: ButtonType.Normal }).height(40).layoutWeight(1).fontSize(14).borderRadius(6)
            .fontColor($r('app.color.wb_text')).backgroundColor($r('app.color.wb_surface'))
            .border({ width: 1, color: $r('app.color.wb_border') })
            .enabled(!this.busy)
            .onClick(() => this.onClose());
          if (this.suggestedFolderName) {
            Button('使用文件夹名', { type: ButtonType.Normal }).height(40).layoutWeight(1).fontSize(14).borderRadius(6)
              .fontColor($r('app.color.wb_text')).backgroundColor($r('app.color.wb_surface'))
              .border({ width: 1, color: $r('app.color.wb_border') })
              .enabled(!this.busy)
              .onClick(() => { this.submitName(this.suggestedFolderName); });
          }
          Button(this.busy ? '创建中…' : '保存项目', { type: ButtonType.Normal }).height(40).layoutWeight(1).fontSize(14).borderRadius(6)
            .fontColor(Color.White).backgroundColor($r('app.color.wb_blue'))
            .enabled(!this.busy)
            .onClick(() => { this.submitName(this.draftName); });
        }.width('100%');
      }.width('100%').padding(20).alignItems(HorizontalAlign.Start).backgroundColor($r('app.color.wb_surface'));
    }.width('100%').constraintSize({ maxHeight: 540 }).scrollBar(BarState.Auto);
  }
}

@Component
export struct BudgetDialogSheet {
  @Prop budget: TaskBudget = {};
  @State private maxTokensText: string = '';
  @State private maxRoundsText: string = '';
  @State private maxCostText: string = '';
  onSaveBudget: (next: TaskBudget) => void = () => {};
  onClose: () => void = () => {};

  aboutToAppear(): void {
    this.maxTokensText = this.budget.maxTokens ? String(this.budget.maxTokens) : '';
    this.maxRoundsText = this.budget.maxToolRounds ? String(this.budget.maxToolRounds) : '';
    this.maxCostText = this.budget.maxCost ? String(this.budget.maxCost) : '';
  }

  build() {
    Column({ space: 12 }) {
      Text('设置任务用量上限').fontSize(20).fontWeight(FontWeight.Bold).fontColor($r('app.color.wb_text'));
      Text('留空表示不限制。')
        .fontSize(14).fontColor($r('app.color.wb_secondary'));
      Text('单任务最大 Token 数（可选）').fontSize(14).fontWeight(FontWeight.Medium).fontColor($r('app.color.wb_text'));
      TextInput({ text: this.maxTokensText, placeholder: '例如 200000' }).type(InputType.Number)
        .height(40).width('100%').fontSize(15).backgroundColor($r('app.color.wb_canvas'))
        .border({ width: 1, color: $r('app.color.wb_border'), radius: 6 })
        .onChange((val: string) => { this.maxTokensText = val; });
      Text('最大工具执行轮次（可选，留空表示不限制）').fontSize(14).fontWeight(FontWeight.Medium).fontColor($r('app.color.wb_text'));
      TextInput({ text: this.maxRoundsText, placeholder: '不限制' }).type(InputType.Number)
        .height(40).width('100%').fontSize(15).backgroundColor($r('app.color.wb_canvas'))
        .border({ width: 1, color: $r('app.color.wb_border'), radius: 6 })
        .onChange((val: string) => { this.maxRoundsText = val; });
      Text('预估成本提醒阈值（可选，USD）').fontSize(14).fontWeight(FontWeight.Medium).fontColor($r('app.color.wb_text'));
      TextInput({ text: this.maxCostText, placeholder: '例如 2.5' })
        .height(40).width('100%').fontSize(15).backgroundColor($r('app.color.wb_canvas'))
        .border({ width: 1, color: $r('app.color.wb_border'), radius: 6 })
        .onChange((val: string) => { this.maxCostText = val; });
      Row({ space: 8 }) {
        Button('取消', { type: ButtonType.Normal }).height(40).layoutWeight(1).fontSize(14).borderRadius(6)
          .fontColor($r('app.color.wb_text')).backgroundColor($r('app.color.wb_surface'))
          .border({ width: 1, color: $r('app.color.wb_border') })
          .onClick(() => this.onClose());
        Button('保存上限', { type: ButtonType.Normal }).height(40).layoutWeight(1).fontSize(14).borderRadius(6)
          .fontColor(Color.White).backgroundColor($r('app.color.wb_blue'))
          .onClick(() => {
            const next: TaskBudget = {};
            const t = Number(this.maxTokensText.trim());
            if (Number.isInteger(t) && t > 0) { next.maxTokens = t; }
            const r = Number(this.maxRoundsText.trim());
            if (Number.isInteger(r) && r >= 1) { next.maxToolRounds = r; }
            const c = Number(this.maxCostText.trim());
            if (Number.isFinite(c) && c > 0) { next.maxCost = c; }
            this.onSaveBudget(next);
            this.onClose();
          });
      }.width('100%');
    }.width('100%').padding(20).alignItems(HorizontalAlign.Start).backgroundColor($r('app.color.wb_surface'));
  }
}
