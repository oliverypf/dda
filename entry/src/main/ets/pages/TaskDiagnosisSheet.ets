import { pasteboard } from '@kit.BasicServicesKit';
import {
  DiagnosableTaskInput,
  ErrorCodeCount,
  filterDiagnosableTasks,
  formatRelativeThreadTime,
  inspectStoredTaskDiagnostics,
  normalizeDisplayTaskTitle,
  RsiSuggestion,
  StoredTaskDiagnosticReport,
  summarizeDiagnosisErrorCodes
} from '@dda/workbench-shared';

export interface DiagnosisLaunchPayload {
  targetTask: DiagnosableTaskInput;
  report: StoredTaskDiagnosticReport;
  symptom: string;
  depth: string;
  modelId: string;
}

@Component
export struct TaskDiagnosisSheet {
  @Prop tasks: DiagnosableTaskInput[] = [];
  @Prop currentProjectId: string = '';
  @Prop availableModels: string[] = [];
  @Prop defaultModel: string = '';
  @Prop initialThreadId: string = '';
  onClose: () => void = () => {};
  onLaunch: (payload: DiagnosisLaunchPayload) => Promise<void> = async () => {};

  @State private filterMode: string = 'all'; // 'all' | 'errors' | 'attention' | 'project'
  @State private searchQuery: string = '';
  @State private selectedErrorCode: string = '';
  @State private selectedThreadId: string = '';
  @State private symptom: string = '';
  @State private depth: string = 'standard'; // 'standard' | 'deep'
  @State private selectedModel: string = '';
  @State private notice: string = '';
  @State private launching: boolean = false;

  aboutToAppear(): void {
    this.selectedModel = this.defaultModel;
    if (this.initialThreadId) {
      this.selectedThreadId = this.initialThreadId;
    } else if (this.tasks.length > 0) {
      this.selectedThreadId = this.tasks[0].threadId;
    }
  }

  private filteredTasks(): DiagnosableTaskInput[] {
    return filterDiagnosableTasks(
      this.tasks,
      this.filterMode,
      this.searchQuery,
      this.currentProjectId,
      this.selectedErrorCode
    );
  }

  private selectedTask(): DiagnosableTaskInput | undefined {
    const list = this.filteredTasks();
    const direct = list.find((item: DiagnosableTaskInput) => item.threadId === this.selectedThreadId);
    if (direct) { return direct; }
    return list.length > 0 ? list[0] : undefined;
  }

  private copyOfflineSummary(markdown: string): void {
    try {
      const data = pasteboard.createData(pasteboard.MIMETYPE_TEXT_PLAIN, markdown);
      const board = pasteboard.getSystemPasteboard();
      board.setData(data).then(() => {
        this.notice = '已复制脱敏诊断摘要到剪贴板';
      }).catch(() => {
        this.notice = '复制失败，请稍后重试';
      });
    } catch (_) {
      this.notice = '当前环境不支持系统剪贴板';
    }
  }

  @Builder
  private filterTab(id: string, label: string) {
    Button(label, { type: ButtonType.Normal })
      .height(28)
      .fontSize(11)
      .padding({ left: 10, right: 10 })
      .borderRadius(6)
      .fontColor(this.filterMode === id ? $r('app.color.wb_accent_text') : $r('app.color.wb_secondary'))
      .backgroundColor(this.filterMode === id ? $r('app.color.wb_selected') : $r('app.color.wb_surface'))
      .border({ width: 1, color: this.filterMode === id ? $r('app.color.wb_blue') : $r('app.color.wb_border') })
      .onClick(() => { this.filterMode = id; });
  }

  build() {
    Column({ space: 10 }) {
      Row() {
        Column({ space: 2 }) {
          Text('问题定位与 RSI 诊断').fontSize(16).fontWeight(FontWeight.Bold).fontColor($r('app.color.wb_text'));
          Text('支持零模型即时离线预检，或启动只读子 Agent 深入定位根因与沉淀改进方案。')
            .fontSize(11).fontColor($r('app.color.wb_muted'));
        }.alignItems(HorizontalAlign.Start).layoutWeight(1);
        Button('关闭', { type: ButtonType.Normal }).height(30).fontSize(12).borderRadius(6)
          .padding({ left: 10, right: 10 }).fontColor($r('app.color.wb_secondary'))
          .backgroundColor($r('app.color.wb_surface')).border({ width: 1, color: $r('app.color.wb_border') })
          .onClick(() => { this.onClose(); });
      }.width('100%');

      Row({ space: 6 }) {
        this.filterTab('all', '全部');
        this.filterTab('errors', '含错误');
        this.filterTab('attention', '需关注');
        this.filterTab('project', '当前项目');
      }.width('100%');

      TextInput({ text: this.searchQuery, placeholder: '搜索任务标题、项目名或错误码…' })
        .height(36).width('100%').fontSize(12)
        .fontColor($r('app.color.wb_text')).placeholderColor($r('app.color.wb_muted'))
        .backgroundColor($r('app.color.wb_surface'))
        .border({ width: 1, color: $r('app.color.wb_border'), radius: 6 })
        .onChange((val: string) => { this.searchQuery = val; });

      if (summarizeDiagnosisErrorCodes(this.tasks).length > 0) {
        Flex({ wrap: FlexWrap.Wrap }) {
          ForEach(summarizeDiagnosisErrorCodes(this.tasks), (item: ErrorCodeCount) => {
            Button(item.code + ' (' + item.count + ')', { type: ButtonType.Normal })
              .height(24).fontSize(10).padding({ left: 8, right: 8 }).margin({ right: 6, bottom: 4 })
              .borderRadius(12)
              .fontColor(this.selectedErrorCode === item.code ? Color.White : $r('app.color.wb_secondary'))
              .backgroundColor(this.selectedErrorCode === item.code ? $r('app.color.wb_blue') : $r('app.color.wb_surface'))
              .border({ width: 1, color: $r('app.color.wb_border') })
              .onClick(() => {
                this.selectedErrorCode = this.selectedErrorCode === item.code ? '' : item.code;
              });
          }, (item: ErrorCodeCount) => item.code);
        }.width('100%');
      }

      Scroll() {
        Column({ space: 10 }) {
          if (this.filteredTasks().length === 0) {
            Text('当前筛选条件下没有可诊断的任务记录。')
              .fontSize(12).fontColor($r('app.color.wb_muted')).padding(10);
          } else {
            Column({ space: 6 }) {
              Text('选择目标任务（' + this.filteredTasks().length + '）')
                .fontSize(12).fontWeight(FontWeight.Medium).fontColor($r('app.color.wb_secondary'));
              ForEach(this.filteredTasks().slice(0, 20), (task: DiagnosableTaskInput) => {
                Button({ type: ButtonType.Normal }) {
                  Row({ space: 8 }) {
                    Column({ space: 2 }) {
                      Text(normalizeDisplayTaskTitle(task.title))
                        .fontSize(13).fontWeight(FontWeight.Medium).fontColor($r('app.color.wb_text'))
                        .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis });
                      Text((task.projectName || '未绑定项目') + ' · ' + task.messages.length + ' 条消息' +
                        (task.updatedAtMs || task.createdAtMs ? (' · ' + formatRelativeThreadTime(task.updatedAtMs ?? task.createdAtMs)) : ''))
                        .fontSize(11).fontColor($r('app.color.wb_muted'));
                    }.alignItems(HorizontalAlign.Start).layoutWeight(1);
                    if (inspectStoredTaskDiagnostics(task).toolFailures + inspectStoredTaskDiagnostics(task).systemErrors > 0) {
                      Text('失败 ' + (inspectStoredTaskDiagnostics(task).toolFailures + inspectStoredTaskDiagnostics(task).systemErrors))
                        .fontSize(10).padding({ left: 6, right: 6, top: 2, bottom: 2 }).borderRadius(4)
                        .fontColor($r('app.color.wb_red')).backgroundColor($r('app.color.wb_warning_bg'));
                    }
                  }.width('100%');
                }.width('100%').padding(10).borderRadius(6)
                  .backgroundColor(this.selectedTask()?.threadId === task.threadId ? $r('app.color.wb_selected') : $r('app.color.wb_surface'))
                  .border({ width: 1, color: this.selectedTask()?.threadId === task.threadId ? $r('app.color.wb_blue') : $r('app.color.wb_border') })
                  .onClick(() => { this.selectedThreadId = task.threadId; });
              }, (task: DiagnosableTaskInput) => task.threadId);
            }.width('100%').alignItems(HorizontalAlign.Start);

            if (this.selectedTask()) {
              this.renderSelectedTriage(this.selectedTask()!);
            }
          }
        }.width('100%').alignItems(HorizontalAlign.Start);
      }.layoutWeight(1).width('100%').scrollBar(BarState.Auto);

      if (this.notice) {
        Text(this.notice).fontSize(11).fontColor($r('app.color.wb_accent_text')).width('100%');
      }
    }.width('100%').height('100%').padding(16).backgroundColor($r('app.color.wb_canvas'));
  }

  @Builder
  private renderSelectedTriage(task: DiagnosableTaskInput) {
    Column({ space: 8 }) {
      Text('离线零模型预检摘要').fontSize(13).fontWeight(FontWeight.Bold).fontColor($r('app.color.wb_text'));
      Text('工具调用 ' + inspectStoredTaskDiagnostics(task).toolCalls +
        ' 次 · 工具失败 ' + inspectStoredTaskDiagnostics(task).toolFailures +
        ' 次 · 系统报错 ' + inspectStoredTaskDiagnostics(task).systemErrors + ' 条')
        .fontSize(12).fontColor($r('app.color.wb_secondary'));
      ForEach(inspectStoredTaskDiagnostics(task).preliminarySignals, (signal: string, idx: number) => {
        Text('• ' + signal).fontSize(12).fontColor($r('app.color.wb_text')).lineHeight(18);
      }, (_signal: string, idx: number) => 'sig-' + idx);

      Text('RSI 递归自我改进建议（手打 RSI：' + inspectStoredTaskDiagnostics(task).rsiShortNote + '）')
        .fontSize(12).fontWeight(FontWeight.Medium).fontColor($r('app.color.wb_accent_text'));
      ForEach(inspectStoredTaskDiagnostics(task).rsiSuggestions, (item: RsiSuggestion, idx: number) => {
        Text('[' + item.dimension + '] ' + item.title + '：' + item.action)
          .fontSize(11).fontColor($r('app.color.wb_secondary')).lineHeight(17);
      }, (_item: RsiSuggestion, idx: number) => 'rsi-' + idx);

      Row({ space: 8 }) {
        Button('复制脱敏原始摘要', { type: ButtonType.Normal }).height(30).fontSize(11).borderRadius(6)
          .padding({ left: 10, right: 10 }).fontColor($r('app.color.wb_text'))
          .backgroundColor($r('app.color.wb_canvas')).border({ width: 1, color: $r('app.color.wb_border') })
          .onClick(() => { this.copyOfflineSummary(inspectStoredTaskDiagnostics(task).offlineHandoffMarkdown); });
      }

      Divider().color($r('app.color.wb_soft_border'));

      Text('补充现象（可选）').fontSize(12).fontWeight(FontWeight.Medium).fontColor($r('app.color.wb_text'));
      TextArea({ text: this.symptom, placeholder: '例如：编辑文件反复失配、网页抓取被拦截或输出中途截断…' })
        .height(64).width('100%').fontSize(12)
        .fontColor($r('app.color.wb_text')).backgroundColor($r('app.color.wb_canvas'))
        .border({ width: 1, color: $r('app.color.wb_border'), radius: 6 })
        .onChange((val: string) => { this.symptom = val; });

      Row({ space: 8 }) {
        Button('标准定位', { type: ButtonType.Normal }).height(30).fontSize(11).borderRadius(6)
          .padding({ left: 10, right: 10 })
          .fontColor(this.depth === 'standard' ? Color.White : $r('app.color.wb_text'))
          .backgroundColor(this.depth === 'standard' ? $r('app.color.wb_blue') : $r('app.color.wb_canvas'))
          .border({ width: 1, color: $r('app.color.wb_border') })
          .onClick(() => { this.depth = 'standard'; });
        Button('深度定位', { type: ButtonType.Normal }).height(30).fontSize(11).borderRadius(6)
          .padding({ left: 10, right: 10 })
          .fontColor(this.depth === 'deep' ? Color.White : $r('app.color.wb_text'))
          .backgroundColor(this.depth === 'deep' ? $r('app.color.wb_blue') : $r('app.color.wb_canvas'))
          .border({ width: 1, color: $r('app.color.wb_border') })
          .onClick(() => { this.depth = 'deep'; });
        Blank();
        if (this.availableModels.length > 0) {
          Select(this.availableModels.map((id: string): SelectOption => { return { value: id }; }))
            .value(this.selectedModel || this.defaultModel || this.availableModels[0])
            .height(30).font({ size: 11 })
            .onSelect((index: number) => {
              if (index >= 0 && index < this.availableModels.length) {
                this.selectedModel = this.availableModels[index];
              }
            });
        }
      }.width('100%');

      Button(this.launching ? '正在启动问题定位…' : '启动问题定位', { type: ButtonType.Normal })
        .width('100%').height(38).fontSize(13).fontWeight(FontWeight.Medium).borderRadius(6)
        .fontColor(Color.White).backgroundColor($r('app.color.wb_blue'))
        .enabled(!this.launching)
        .onClick(async () => {
          this.launching = true;
          try {
            const report = inspectStoredTaskDiagnostics(task);
            await this.onLaunch({
              targetTask: task,
              report: report,
              symptom: this.symptom.trim(),
              depth: this.depth,
              modelId: this.selectedModel || this.defaultModel
            });
          } finally {
            this.launching = false;
          }
        });
    }.width('100%').alignItems(HorizontalAlign.Start).padding(12)
      .backgroundColor($r('app.color.wb_surface'))
      .border({ width: 1, color: $r('app.color.wb_border'), radius: 8 });
  }
}
