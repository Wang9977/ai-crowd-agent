export type CrowdIntent = "tag_crowd" | "model_crowd" | "preset_skill" | "unknown";

export type LogicOperator = "and" | "or" | "not";

export type FieldType = "enum" | "number" | "dateRange" | "brand" | "category";

export type CompareOperator = "eq" | "in" | "gte" | "lte" | "between" | "within_days";

export interface AgentRequest {
  input: string;
  userId: string;
  sceneId: string;
  llmNormalizedInput?: string;
  tagAccess?: TagAccessContext;
}

export interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  createdAt: number;
  result?: MainAgentResult;
  traceId?: string;
 }

export type AgentTurnMode = "create" | "modify";

export type PatchOperation = "replace" | "add" | "remove";

export interface PatchCommand {
  commandId: string;
  traceId: string;
  op: PatchOperation;
  path: string;
  value?: string | number | string[] | Record<string, unknown>;
  from?: string | number | string[] | Record<string, unknown>;
  targetNodeId: string;
  targetField: string;
  reason: string;
}

export interface AgentTraceNode {
  nodeId: string;
  nodeType: "llmNormalize" | "routeIntent" | "subAgent" | "finalize";
  label: string;
  input: string;
  output: Record<string, unknown>;
  status: "pending" | "completed" | "patched" | "skipped";
  dependsOn: string[];
  invalidatedBy?: string;
  patchCommands?: PatchCommand[];
}

export interface AgentTraceEdge {
  from: string;
  to: string;
  reason: string;
}

export interface AgentWorkflowTrace {
  traceId: string;
  mode: AgentTurnMode;
  originalInput: string;
  currentInput: string;
  createdAt: number;
  updatedAt: number;
  nodes: AgentTraceNode[];
  edges: AgentTraceEdge[];
  patchCommands: PatchCommand[];
}

export interface AgentSessionState {
  sessionId: string;
  userId: string;
  sceneId: string;
  messages: ChatMessage[];
  workingInput: string;
  pendingSlots: string[];
  latestResult: MainAgentResult | null;
  activeTraceId?: string;
  traces: AgentWorkflowTrace[];
}

export interface AgentTraceStep {
  agent: "MainAgent" | "TagCrowdAgent" | "ModelCrowdAgent" | "PresetCrowdSkillAgent" | "ChatAgent";
  node: string;
  status: "success" | "warning" | "skipped";
  detail: string;
  durationMs?: number;
}

export interface AgentUIBlock {
  componentType: "intentCard" | "logicTree" | "tagCondition" | "slotQuestion" | "confirmPanel" | "resultCard";
  payload: Record<string, unknown>;
}

export interface TagParamDefinition {
  key: string;
  label: string;
  type: FieldType;
  required: boolean;
  options?: Array<{ label: string; value: string; aliases?: string[] }>;
}

export interface TagDefinition {
  tagId: string;
  tagCode: string;
  label: string;
  aliases: string[];
  description: string;
  componentType: "behaviorTag" | "profileTag" | "preferenceTag";
  params: TagParamDefinition[];
}

export interface TagAccessContext {
  authorizedTags: TagDefinition[];
  candidateTags: TagDefinition[];
  promptTags: TagDefinition[];
  strategy: "all_authorized" | "hybrid_vector" | "lexical_fallback";
  source: "api" | "local";
  totalAuthorized: number;
  promptTagLimit: number;
}

export interface BehaviorDimensionResolution {
  dimension?: number;
  brandCode?: number;
  brandName?: string;
  cateName?: string;
  cateCode?: string;
}

export type CrowdConditionNode =
  | {
      type: "tag";
      labelName: string;
      dimension?: number;
      brandCode?: number;
      brandName?: string;
      cateName?: string;
      cateCode?: string;
      time?: number;
      labelCode: number;
    }
  | {
      type: "operator";
      value: "AND" | "OR" | "NOT";
    };

export interface AtomicTagDSLNode {
  id: string;
  type: "tag";
  value?: string;
  tagName: string;
  context: string;
  negative: boolean;
}

export interface OperatorDSLNode {
  id: string;
  type: "operator";
  value: LogicOperator;
}

export interface GroupDSLNode {
  id: string;
  type: "group";
  children: DSLNode[];
}

export type DSLNode = AtomicTagDSLNode | OperatorDSLNode | GroupDSLNode;

export interface ParsedTagCondition {
  nodeId: string;
  tagId: string;
  tagCode: string;
  label: string;
  componentType: TagDefinition["componentType"];
  params: Record<string, string | number | string[]>;
  missingSlots: string[];
  sourceText: string;
  confidence: number;
  fromKnowledgeBase: boolean;
}

export interface ProtocolTagNode {
  id: string;
  type: 2;
  label: string;
  tagId: string;
  tagCode: string;
  componentType: TagDefinition["componentType"];
  params: Record<string, string | number | string[]>;
  validators: Array<{ field: string; required: boolean; message: string }>;
}

export interface ProtocolOperatorNode {
  id: string;
  type: 1;
  operator: LogicOperator;
}

export interface ProtocolGroupNode {
  id: string;
  type: 4;
  children: ProtocolNode[];
}

export type ProtocolNode = ProtocolTagNode | ProtocolOperatorNode | ProtocolGroupNode;

export interface SubAgentResult {
  handledBy: CrowdIntent;
  answer: string;
  dsl: DSLNode[];
  conditions: ParsedTagCondition[];
  condition: CrowdConditionNode[];
  protocol: ProtocolNode[];
  missingSlots: string[];
  ui: AgentUIBlock[];
  trace: AgentTraceStep[];
}

export interface MainAgentResult extends SubAgentResult {
  intent: CrowdIntent;
  intentLabel: string;
  needConfirm: boolean;
  canCreate: boolean;
  warnings: string[];
  structuredOutput: {
    intent: CrowdIntent;
    route: string;
    needConfirm: boolean;
    dsl: DSLNode[];
    condition: CrowdConditionNode[];
    protocol: ProtocolNode[];
    missingSlots: string[];
  };
}
