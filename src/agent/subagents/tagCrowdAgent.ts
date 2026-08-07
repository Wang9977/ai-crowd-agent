import type {
  AgentRequest,
  AgentTraceStep,
  AgentUIBlock,
  AtomicTagDSLNode,
  DSLNode,
  OperatorDSLNode,
  ParsedTagCondition,
  ProtocolNode,
  ProtocolOperatorNode,
  ProtocolTagNode,
  TagDefinition,
} from "../types";
import { getAuthorizedTags, matchAuthorizedTag, ragSearchRelevantTags, recallHistoricalRule } from "../services/tagService";
import { extractNumbers, extractTimeRange, includesAny, makeId, splitByLogicWords } from "../utils/text";

type BehaviorDimensions = {
  brand?: string;
  category?: string;
};

function toOperator(part: string): OperatorDSLNode | null {
  if (part === "且") return { id: makeId("op", 0), type: "operator", value: "and" };
  if (part === "或") return { id: makeId("op", 0), type: "operator", value: "or" };
  if (part === "非") return { id: makeId("op", 0), type: "operator", value: "not" };
  return null;
}

function extractBrand(context: string) {
  if (includesAny(context, ["小米"])) return "小米";
  if (includesAny(context, ["苹果", "iphone"])) return "苹果";
  if (includesAny(context, ["华为"])) return "华为";
  return undefined;
}

function extractCategory(context: string) {
  if (includesAny(context, ["手机", "iphone"])) return "手机";
  if (includesAny(context, ["数码", "电脑"])) return "数码";
  if (includesAny(context, ["母婴", "奶粉"])) return "母婴";
  if (includesAny(context, ["美妆", "护肤", "彩妆"])) return "美妆";
  if (includesAny(context, ["家电", "冰箱", "空调"])) return "家电";
  return undefined;
}

function parseBehaviorDimensions(context: string): BehaviorDimensions {
  return {
    brand: extractBrand(context),
    category: extractCategory(context),
  };
}

function mergeBehaviorContext(context: string, dimensions: BehaviorDimensions) {
  const brand = extractBrand(context) ?? dimensions.brand;
  const category = extractCategory(context) ?? dimensions.category;
  if (!brand && !category) return context;

  const suffix = `${brand ?? ""}${category ?? ""}`;
  if (!suffix || context.includes(suffix)) return context;
  if (brand && context.includes(brand) && category && context.includes(category)) return context;
  return `${context.replace(/(?:的)?(?:人|用户|会员)$/, "")}${suffix}`;
}

function buildLogicDSL(input: string, tags: TagDefinition[], recalledTags: TagDefinition[]) {
  const parts = splitByLogicWords(input);
  let tagIndex = 0;
  let opIndex = 0;
  let nextNegative = false;
  const promptDimensions = parseBehaviorDimensions(input);

  return parts.reduce<DSLNode[]>((nodes, part) => {
    const operator = toOperator(part);
    if (operator) {
      if (operator.value === "not") {
        nextNegative = true;
      } else {
        nodes.push({ ...operator, id: makeId("op", opIndex) });
        opIndex += 1;
      }
      return nodes;
    }

    const tag = matchAuthorizedTag(part, recalledTags) ?? matchAuthorizedTag(part, tags);
    const recalled = tag ? null : recallHistoricalRule(part);
    const fallbackTag = recalled ? tags.find((item) => item.tagCode === recalled.tagCode) : null;
    const matchedTag = tag ?? fallbackTag;
    if (!matchedTag) return nodes;

    const context = matchedTag.componentType === "behaviorTag" ? mergeBehaviorContext(part, promptDimensions) : part;
    const tagNode: AtomicTagDSLNode = {
      id: makeId("tag", tagIndex),
      type: "tag",
      value: matchedTag.label,
      tagName: matchedTag.label,
      context,
      negative: nextNegative,
    };
    if (nextNegative && nodes[nodes.length - 1]?.type !== "operator") {
      nodes.push({ id: makeId("op", opIndex), type: "operator", value: "not" });
      opIndex += 1;
    }
    nodes.push(tagNode);
    tagIndex += 1;
    nextNegative = false;
    return nodes;
  }, []);
}

function findEnumParam(context: string, tag: TagDefinition, paramKey: string) {
  const param = tag.params.find((item) => item.key === paramKey);
  if (!param?.options) return [];

  if (paramKey === "levels" && includesAny(context, ["A/B", "a/b", "AB级", "A、B", "A和B"])) {
    return ["A", "B"];
  }

  return param.options
    .filter((option) => includesAny(context, [option.label, option.value, ...(option.aliases ?? [])]))
    .map((option) => option.value);
}

function parseTagParams(node: AtomicTagDSLNode, tag: TagDefinition) {
  const params: Record<string, string | number | string[]> = {};
  const recalled = recallHistoricalRule(node.context);
  const recalledParams = recalled?.params as Record<string, string | number | string[]> | undefined;

  for (const param of tag.params) {
    if (param.type === "dateRange") {
      params[param.key] = extractTimeRange(node.context);
    }
    if (param.type === "brand") {
      const brand = extractBrand(node.context);
      if (brand) params[param.key] = brand;
    }
    if (param.type === "category") {
      const values = findEnumParam(node.context, tag, param.key);
      if (values.length > 0) params[param.key] = values;
      if (!params[param.key]) {
        const category = extractCategory(node.context);
        if (category) params[param.key] = category;
      }
    }
    if (param.type === "enum") {
      const values = findEnumParam(node.context, tag, param.key);
      if (values.length > 0) params[param.key] = values;
      if (!params[param.key] && recalled?.tagCode === tag.tagCode && recalledParams?.[param.key]) {
        params[param.key] = recalledParams[param.key];
      }
    }
    if (param.type === "number") {
      const number = extractNumbers(node.context)[0];
      if (number !== undefined && includesAny(node.context, ["金额", "消费", "元", "客单价"])) params[param.key] = number;
    }
  }

  const missingSlots = tag.params.filter((param) => param.required && params[param.key] === undefined).map((param) => param.label);
  return { params, missingSlots, fromKnowledgeBase: Boolean(recalled?.tagCode === tag.tagCode) };
}

async function parseAtomicTag(node: AtomicTagDSLNode, tags: TagDefinition[]): Promise<ParsedTagCondition> {
  const tag = matchAuthorizedTag(node.context, tags) ?? tags.find((item) => item.label === node.tagName);
  if (!tag) {
    return {
      nodeId: node.id,
      tagId: "unknown",
      tagCode: "unknown",
      label: node.tagName,
      componentType: "profileTag",
      params: {},
      missingSlots: ["合法标签"],
      sourceText: node.context,
      confidence: 0.1,
      fromKnowledgeBase: false,
    };
  }

  const parsed =
    tag.componentType === "behaviorTag"
      ? await parseBehaviorTag(node, tag)
      : await Promise.resolve(parseTagParams(node, tag));
  return {
    nodeId: node.id,
    tagId: tag.tagId,
    tagCode: tag.tagCode,
    label: tag.label,
    componentType: tag.componentType,
    params: parsed.params,
    missingSlots: parsed.missingSlots,
    sourceText: node.context,
    confidence: parsed.missingSlots.length === 0 ? (parsed.fromKnowledgeBase ? 0.76 : 0.88) : 0.58,
    fromKnowledgeBase: parsed.fromKnowledgeBase,
  };
}

async function parseBehaviorTag(node: AtomicTagDSLNode, tag: TagDefinition) {
  const [timeRange, dimensions, baseParams] = await Promise.all([
    Promise.resolve(extractTimeRange(node.context)),
    Promise.resolve(parseBehaviorDimensions(node.context)),
    Promise.resolve(parseTagParams(node, tag)),
  ]);

  return {
    ...baseParams,
    params: {
      ...baseParams.params,
      timeRange,
      ...(dimensions.brand ? { brand: dimensions.brand } : {}),
      ...(dimensions.category ? { category: dimensions.category } : {}),
    },
  };
}

function buildProtocol(dsl: DSLNode[], conditions: ParsedTagCondition[], tags: TagDefinition[]) {
  return dsl.flatMap<ProtocolNode>((node, index) => {
    if (node.type === "operator") {
      return [{ id: node.id, type: 1, operator: node.value } satisfies ProtocolOperatorNode];
    }
    if (node.type === "group") {
      return [{ id: node.id, type: 4, children: [] }];
    }

    const condition = conditions.find((item) => item.nodeId === node.id);
    const tag = tags.find((item) => item.tagCode === condition?.tagCode);
    if (!condition || !tag) return [];

    const tagNode: ProtocolTagNode = {
      id: node.id,
      type: 2,
      label: condition.label,
      tagId: condition.tagId,
      tagCode: condition.tagCode,
      componentType: condition.componentType,
      params: condition.params,
      validators: tag.params.map((param) => ({
        field: param.key,
        required: param.required,
        message: `请补充${param.label}`,
      })),
    };

    if (node.negative && dsl[index - 1]?.type !== "operator") {
      return [{ id: makeId("op_auto_not", index), type: 1, operator: "not" }, tagNode];
    }

    return [tagNode];
  });
}

function buildUI(protocol: ProtocolNode[], conditions: ParsedTagCondition[], missingSlots: string[]): AgentUIBlock[] {
  return [
    {
      componentType: "logicTree",
      payload: { title: "逻辑树返显", protocol },
    },
    ...conditions.map((condition) => ({
      componentType: "tagCondition" as const,
      payload: { condition },
    })),
    missingSlots.length > 0
      ? { componentType: "slotQuestion", payload: { title: "请补充必要参数", missingSlots } }
      : { componentType: "confirmPanel", payload: { title: "确认后创建人群", action: "createCrowd" } },
  ];
}

export async function runTagCrowdAgent(request: AgentRequest) {
  const started = performance.now();
  const tags = getAuthorizedTags(request.userId, request.sceneId);
  const recalledTags = ragSearchRelevantTags(request.input, tags);
  const dsl = buildLogicDSL(request.input, tags, recalledTags);
  const atomicNodes = dsl.filter((node): node is AtomicTagDSLNode => node.type === "tag");
  const conditions = await Promise.all(atomicNodes.map((node) => parseAtomicTag(node, tags)));
  const protocol = buildProtocol(dsl, conditions, tags);
  const missingSlots = [...new Set(conditions.flatMap((condition) => condition.missingSlots))];

  const trace: AgentTraceStep[] = [
    {
      agent: "TagCrowdAgent",
      node: "RAG 标签召回",
      status: recalledTags.length > 0 ? "success" : "warning",
      detail:
        recalledTags.length > 0
          ? `从授权标签库召回 ${recalledTags.length} 个相关标签：${recalledTags.map((tag) => tag.label).join("、")}`
          : "没有召回到相关授权标签",
      durationMs: Math.round(performance.now() - started),
    },
    {
      agent: "TagCrowdAgent",
      node: "LLM DSL 逻辑规划",
      status: dsl.length > 0 ? "success" : "warning",
      detail:
        dsl.length > 0
          ? `结合用户 prompt、召回标签和交并差关系，生成 ${dsl.length} 个 DSL 节点，其中标签节点 ${atomicNodes.length} 个`
          : "没有从自然语言中识别到可执行标签 DSL",
    },
    {
      agent: "TagCrowdAgent",
      node: "原子标签解析工作流",
      status: conditions.length > 0 ? "success" : "warning",
      detail: `并行触发 ${conditions.length} 个标签解析任务；行为标签并发解析维度、时间并拼接标签 JSON`,
    },
    {
      agent: "TagCrowdAgent",
      node: "最终 JSON 协议拼接",
      status: missingSlots.length === 0 ? "success" : "warning",
      detail: missingSlots.length === 0 ? "协议完整，等待用户确认" : `仍缺少 ${missingSlots.join("、")}`,
    },
  ];

  return {
    handledBy: "tag_crowd" as const,
    answer: missingSlots.length > 0 ? "已生成部分圈人逻辑，但还需要补齐必要参数。" : "已生成标签圈人逻辑树，请确认后创建人群。",
    dsl,
    conditions,
    protocol,
    missingSlots,
    ui: buildUI(protocol, conditions, missingSlots),
    trace,
  };
}
