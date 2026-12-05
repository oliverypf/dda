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
        Text('当前设备的访问权限').fontSize(18).fontWeight(FontWeight.Bold).fontColor($r('app.color.wb_text')).layoutWeight(1);
        Button('关闭', { type: ButtonType.Normal }).height(30).fontSize(12).borderRadius(6)
          .padding({ left: 10, right: 10 }).fontColor($r('app.color.wb_secondary')).backgroundColor($r('app.color.wb_hover'))
          .onClick(() => this.onClose());
      }.width('100%');

      if (!this.confirmFullOpen) {
        Row({ space: 10 }) {
          Column({ space: 3 }) {
            Text(this.currentMode === ACCESS_MODE_FULL_ACCESS ? '允许完全访问（已开启）' : '逐项确认（默认）')
              .fontSize(14).fontWeight(FontWeight.Medium).fontColor($r('app.color.wb_text'));
            Text(this.currentMode === ACCESS_MODE_FULL_ACCESS ?
              '工作区内的文件读写与受控命令将自动放行，不再逐项弹窗审批。' :
              '所有写入、删除和项目命令均需在对话中经你核对后批准一次。')
              .fontSize(12).fontColor($r('app.color.wb_secondary'));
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
          Text('确认允许完全访问？').fontSize(16).fontWeight(FontWeight.Bold).fontColor($r('app.color.wb_amber'));
          Text('开启后，Agent 将在当前设备工作区内自动执行以下操作，不再逐项弹窗确认：')
            .fontSize(12).fontColor($r('app.color.wb_secondary'));
          Column({ space: 6 }) {
            Text('• 文件操作：创建、修改、重命名与删除项目内文件').fontSize(12).fontColor($r('app.color.wb_text'));
            Text('• 终端命令：自动运行受控项目命令与代码校验').fontSize(12).fontColor($r('app.color.wb_text'));
            Text('• 访问互联网：向已配置的模型与决策服务发送项目内容').fontSize(12).fontColor($r('app.color.wb_text'));
          }.width('100%').alignItems(HorizontalAlign.Start).padding(10)
            .backgroundColor($r('app.color.wb_warning_bg'))
            .border({ width: 1, color: $r('app.color.wb_amber'), radius: 6 });
          Text('安全边界提示：完全访问不是系统沙箱，请确认当前项目数据可安全由模型自动修改。')
            .fontSize(11).fontColor($r('app.color.wb_secondary'));
          Row({ space: 8 }) {
            Checkbox({ name: 'risk', group: 'access-risk' })
              .select(this.riskChecked)
              .onChange((val: boolean) => { this.riskChecked = val; });
            Text('我已了解风险，并对自己的数据安全负责').fontSize(12).fontColor($r('app.color.wb_text')).layoutWeight(1);
          }.width('100%');
          Row({ space: 8 }) {
            Button('取消', { type: ButtonType.Normal }).height(36).layoutWeight(1).fontSize(12).borderRadius(6)
              .fontColor($r('app.color.wb_text')).backgroundColor($r('app.color.wb_surface'))
              .border({ width: 1, color: $r('app.color.wb_border') })
              .onClick(() => { this.confirmFullOpen = false; });
            Button('允许完全访问', { type: ButtonType.Normal }).height(36).layoutWeight(1).fontSize(12).borderRadius(6)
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
  @State private newName: string = '';
  onSelectProject: (id: string) => void = () => {};
  onCreateProject: (name: string) => void = () => {};
  onClose: () => void = () => {};

  build() {
    Column({ space: 12 }) {
      Row() {
        Text('选择项目').fontSize(18).fontWeight(FontWeight.Bold).fontColor($r('app.color.wb_text')).layoutWeight(1);
        Button('关闭', { type: ButtonType.Normal }).height(30).fontSize(12).borderRadius(6)
          .padding({ left: 10, right: 10 }).fontColor($r('app.color.wb_secondary')).backgroundColor($r('app.color.wb_hover'))
          .onClick(() => this.onClose());
      }.width('100%');

      Column({ space: 6 }) {
        ForEach(this.projects, (proj: StoredProject) => {
          Button({ type: ButtonType.Normal }) {
            Row({ space: 8 }) {
              Text(proj.name).fontSize(13).fontWeight(FontWeight.Medium).fontColor($r('app.color.wb_text')).layoutWeight(1);
              if (proj.id === this.lastProjectId) {
                Text('上次使用').fontSize(11).fontColor($r('app.color.wb_accent_text'));
              }
              if (proj.id === this.currentProjectId) {
                Text('当前').fontSize(11).fontColor($r('app.color.wb_green'));
              }
            }.width('100%');
          }.width('100%').height(40).padding({ left: 12, right: 12 }).borderRadius(6)
            .backgroundColor(proj.id === this.currentProjectId ? $r('app.color.wb_selected') : $r('app.color.wb_canvas'))
            .border({ width: 1, color: $r('app.color.wb_border') })
            .onClick(() => { this.onSelectProject(proj.id); this.onClose(); });
        }, (proj: StoredProject) => proj.id);

        Button({ type: ButtonType.Normal }) {
          Row() {
            Text('不选择项目（未绑定项目）').fontSize(13).fontColor($r('app.color.wb_secondary')).layoutWeight(1);
            if (this.currentProjectId === '__projectless__') {
              Text('当前').fontSize(11).fontColor($r('app.color.wb_green'));
            }
          }.width('100%');
        }.width('100%').height(38).padding({ left: 12, right: 12 }).borderRadius(6)
          .backgroundColor($r('app.color.wb_canvas')).border({ width: 1, color: $r('app.color.wb_soft_border') })
          .onClick(() => { this.onSelectProject('__projectless__'); this.onClose(); });
      }.width('100%');

      Divider().color($r('app.color.wb_border'));
      Text('添加项目').fontSize(13).fontWeight(FontWeight.Medium).fontColor($r('app.color.wb_text'));
      Row({ space: 8 }) {
        TextInput({ text: this.newName, placeholder: '输入新项目名称' })
          .height(36).layoutWeight(1).fontSize(13).maxLength(80)
          .backgroundColor($r('app.color.wb_canvas')).border({ width: 1, color: $r('app.color.wb_border'), radius: 6 })
          .onChange((val: string) => { this.newName = val; });
        Button('创建并切换', { type: ButtonType.Normal }).height(36).fontSize(12).borderRadius(6)
          .padding({ left: 12, right: 12 }).fontColor(Color.White).backgroundColor($r('app.color.wb_blue'))
          .enabled(this.newName.trim().length > 0)
          .onClick(() => {
            const name = this.newName.trim();
            this.newName = '';
            this.onCreateProject(name);
            this.onClose();
          });
      }.width('100%');
    }.width('100%').padding(20).alignItems(HorizontalAlign.Start).backgroundColor($r('app.color.wb_surface'));
  }
}

@Component
export struct BudgetDialogSheet {
  @Prop budget: TaskBudget = {};
  @State private maxTokensText: string = '';
  @State private maxRoundsText: string = '12';
  @State private maxCostText: string = '';
  onSaveBudget: (next: TaskBudget) => void = () => {};
  onClose: () => void = () => {};

  aboutToAppear(): void {
    this.maxTokensText = this.budget.maxTokens ? String(this.budget.maxTokens) : '';
    this.maxRoundsText = this.budget.maxToolRounds ? String(this.budget.maxToolRounds) : '12';
    this.maxCostText = this.budget.maxCost ? String(this.budget.maxCost) : '';
  }

  build() {
    Column({ space: 12 }) {
      Text('设置任务用量上限').fontSize(18).fontWeight(FontWeight.Bold).fontColor($r('app.color.wb_text'));
      Text('留空表示不设额外限制（工具执行轮次默认 12 轮，最高 24 轮）。')
        .fontSize(12).fontColor($r('app.color.wb_secondary'));
      Text('单任务最大 Token 数（可选）').fontSize(12).fontWeight(FontWeight.Medium).fontColor($r('app.color.wb_text'));
      TextInput({ text: this.maxTokensText, placeholder: '例如 200000' }).type(InputType.Number)
        .height(36).width('100%').fontSize(13).backgroundColor($r('app.color.wb_canvas'))
        .border({ width: 1, color: $r('app.color.wb_border'), radius: 6 })
        .onChange((val: string) => { this.maxTokensText = val; });
      Text('最大工具执行轮次（1 - 24）').fontSize(12).fontWeight(FontWeight.Medium).fontColor($r('app.color.wb_text'));
      TextInput({ text: this.maxRoundsText, placeholder: '12' }).type(InputType.Number)
        .height(36).width('100%').fontSize(13).backgroundColor($r('app.color.wb_canvas'))
        .border({ width: 1, color: $r('app.color.wb_border'), radius: 6 })
        .onChange((val: string) => { this.maxRoundsText = val; });
      Text('预估成本提醒阈值（可选，USD）').fontSize(12).fontWeight(FontWeight.Medium).fontColor($r('app.color.wb_text'));
      TextInput({ text: this.maxCostText, placeholder: '例如 2.5' })
        .height(36).width('100%').fontSize(13).backgroundColor($r('app.color.wb_canvas'))
        .border({ width: 1, color: $r('app.color.wb_border'), radius: 6 })
        .onChange((val: string) => { this.maxCostText = val; });
      Row({ space: 8 }) {
        Button('取消', { type: ButtonType.Normal }).height(36).layoutWeight(1).fontSize(12).borderRadius(6)
          .fontColor($r('app.color.wb_text')).backgroundColor($r('app.color.wb_surface'))
          .border({ width: 1, color: $r('app.color.wb_border') })
          .onClick(() => this.onClose());
        Button('保存上限', { type: ButtonType.Normal }).height(36).layoutWeight(1).fontSize(12).borderRadius(6)
          .fontColor(Color.White).backgroundColor($r('app.color.wb_blue'))
          .onClick(() => {
            const next: TaskBudget = {};
            const t = Number(this.maxTokensText.trim());
            if (Number.isInteger(t) && t > 0) { next.maxTokens = t; }
            const r = Number(this.maxRoundsText.trim());
            if (Number.isInteger(r) && r >= 1 && r <= 24) { next.maxToolRounds = r; }
            const c = Number(this.maxCostText.trim());
            if (Number.isFinite(c) && c > 0) { next.maxCost = c; }
            this.onSaveBudget(next);
            this.onClose();
          });
      }.width('100%');
    }.width('100%').padding(20).alignItems(HorizontalAlign.Start).backgroundColor($r('app.color.wb_surface'));
  }
}
