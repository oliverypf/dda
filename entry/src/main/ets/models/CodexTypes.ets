export enum ConnectionState {
  Disconnected = 'disconnected',
  Connecting = 'connecting',
  Connected = 'connected',
  Error = 'error'
}

export enum MessageRole {
  User = 'user',
  Assistant = 'assistant',
  Tool = 'tool',
  System = 'system'
}

export enum SessionEventKind {
  ConnectionChanged = 'connectionChanged',
  ThreadStarted = 'threadStarted',
  TurnStarted = 'turnStarted',
  AssistantDelta = 'assistantDelta',
  ThinkingDelta = 'thinkingDelta',
  RoleActivity = 'roleActivity',
  RoutingDecision = 'routingDecision',
  ContextCompacted = 'contextCompacted',
  CommandOutputDelta = 'commandOutputDelta',
  ToolStarted = 'toolStarted',
  ToolCompleted = 'toolCompleted',
  ApprovalRequired = 'approvalRequired',
  ClarificationRequired = 'clarificationRequired',
  ModelUsage = 'modelUsage',
  TurnCompleted = 'turnCompleted',
  Error = 'error'
}

export interface ClarificationOption {
  optionId: string;
  label: string;
}

export interface ClarificationRequest {
  id: string;
  question: string;
  options: ClarificationOption[];
}

export interface ImageAttachment {
  id: string;
  name: string;
  mime: string;
}

export interface MessageWebSource {
  url: string;
  title?: string;
}

export interface ChatMessage {
  id: string;
  role: MessageRole;
  text: string;
  title?: string;
  status?: string;
  images?: ImageAttachment[];
  thinkingText?: string;
  thinkingDurationMs?: number;
  toolName?: string;
  createdAtMs?: number;
  runId?: string;
  durationMs?: number;
  networkTarget?: string;
  webSources?: MessageWebSource[];
  modelLabel?: string;
  outcomeClass?: string;
  errorCode?: string;
  subagentLabel?: string;
}

export interface ApprovalRequest {
  id: string;
  command: string;
  reason: string;
  digest?: string;
  toolName?: string;
  riskLevel?: string;
  canAlwaysAllow?: boolean;
  canAllowForTask?: boolean;
  allowKey?: string;
}

export interface WorkspaceEntry {
  path: string;
  fileName: string;
  isDirectory: boolean;
  isFile: boolean;
}

export interface ModelUsage {
  inputTokens: number;
  outputTokens: number;
  cachedTokens?: number;
  cacheReported?: boolean;
  latencyMs?: number;
  ttftMs?: number;
  generationMs?: number;
}

export interface SessionEvent {
  kind: SessionEventKind;
  id: string;
  text?: string;
  state?: ConnectionState;
  threadId?: string;
  turnId?: string;
  itemId?: string;
  command?: string;
  reason?: string;
  requestId?: string;
  digest?: string;
  toolName?: string;
  riskLevel?: string;
  canAlwaysAllow?: boolean;
  canAllowForTask?: boolean;
  allowKey?: string;
  question?: string;
  options?: ClarificationOption[];
  usage?: ModelUsage;
  durationMs?: number;
  routingJson?: string;
  networkTarget?: string;
  webSourcesJson?: string;
  outcomeClass?: string;
  errorCode?: string;
  subagentLabel?: string;
}

export type SessionEventListener = (event: SessionEvent) => void;

export interface CodexTransport {
  connect(listener: SessionEventListener): Promise<void>;
  disconnect(): Promise<void>;
  startThread(): Promise<string>;
  sendTurn(threadId: string, input: string): Promise<string>;
  readDirectory(path: string): Promise<Array<WorkspaceEntry>>;
  readFile(path: string): Promise<string>;
  resolveApproval(requestId: string, approved: boolean, displayedDigest?: string): void;
  resolveClarification?(requestId: string, answer: string, selectedOptionId?: string): void;
  steerTurn?(input: string): boolean;
}
