import type { TagDefinition } from "../types";

export const authorizedTagCatalog: TagDefinition[] = [
  {
    tagId: "tag_browse_behavior",
    tagCode: "browse_behavior",
    label: "浏览行为",
    aliases: ["浏览", "访问", "看过", "浏览过", "逛过"],
    description: "用户在指定时间范围内浏览过品牌、类目或商品。",
    componentType: "behaviorTag",
    params: [
      { key: "timeRange", label: "时间范围", type: "dateRange", required: true },
      { key: "brand", label: "品牌", type: "brand", required: false },
      { key: "category", label: "类目", type: "category", required: false },
    ],
  },
  {
    tagId: "tag_purchase_behavior",
    tagCode: "purchase_behavior",
    label: "购买行为",
    aliases: ["购买", "下单", "成交", "支付", "买过"],
    description: "用户在指定时间范围内发生购买或支付行为。",
    componentType: "behaviorTag",
    params: [
      { key: "timeRange", label: "时间范围", type: "dateRange", required: true },
      { key: "brand", label: "品牌", type: "brand", required: false },
      { key: "category", label: "类目", type: "category", required: false },
      { key: "amount", label: "消费金额", type: "number", required: false },
    ],
  },
  {
    tagId: "tag_cart_behavior",
    tagCode: "cart_behavior",
    label: "加购行为",
    aliases: ["加购", "加入购物车", "购物车"],
    description: "用户在指定时间范围内发生加购行为。",
    componentType: "behaviorTag",
    params: [
      { key: "timeRange", label: "时间范围", type: "dateRange", required: true },
      { key: "brand", label: "品牌", type: "brand", required: false },
      { key: "category", label: "类目", type: "category", required: false },
    ],
  },
  {
    tagId: "tag_user_level",
    tagCode: "user_level",
    label: "用户等级",
    aliases: ["用户等级", "会员等级", "高价值", "优质用户", "核心用户", "A/B级", "a级", "b级"],
    description: "按用户价值等级筛选。",
    componentType: "profileTag",
    params: [
      {
        key: "levels",
        label: "等级",
        type: "enum",
        required: true,
        options: [
          { label: "A 级", value: "A", aliases: ["a级", "高价值", "核心用户"] },
          { label: "B 级", value: "B", aliases: ["b级", "优质用户"] },
          { label: "C 级", value: "C", aliases: ["c级", "普通用户"] },
        ],
      },
    ],
  },
  {
    tagId: "tag_city_tier",
    tagCode: "city_tier",
    label: "城市线级",
    aliases: ["城市", "城市线级", "一线", "二线", "三线", "高线城市", "下沉"],
    description: "按用户常驻城市线级筛选。",
    componentType: "profileTag",
    params: [
      {
        key: "tiers",
        label: "城市线级",
        type: "enum",
        required: true,
        options: [
          { label: "一线城市", value: "tier_1", aliases: ["一线", "一线城市", "高线"] },
          { label: "二线城市", value: "tier_2", aliases: ["二线", "二线城市"] },
          { label: "三线及以下", value: "tier_3_minus", aliases: ["三线", "下沉", "低线"] },
        ],
      },
    ],
  },
  {
    tagId: "tag_category_preference",
    tagCode: "category_preference",
    label: "偏好品类",
    aliases: ["偏好", "品类偏好", "类目偏好", "母婴", "美妆", "数码", "家电", "手机"],
    description: "按长期浏览、加购、购买行为推断用户偏好品类。",
    componentType: "preferenceTag",
    params: [
      {
        key: "categories",
        label: "偏好品类",
        type: "enum",
        required: true,
        options: [
          { label: "母婴", value: "mother_baby", aliases: ["母婴", "宝宝", "奶粉"] },
          { label: "美妆", value: "beauty", aliases: ["美妆", "护肤", "彩妆"] },
          { label: "数码", value: "digital", aliases: ["数码", "手机", "电脑"] },
          { label: "家电", value: "appliance", aliases: ["家电", "冰箱", "空调"] },
        ],
      },
    ],
  },
  {
    tagId: "tag_active_days",
    tagCode: "active_days_30d",
    label: "近 30 天活跃天数",
    aliases: ["活跃", "活跃天数", "访问天数", "登录天数"],
    description: "近 30 天内用户访问或登录的天数。",
    componentType: "profileTag",
    params: [{ key: "days", label: "活跃天数", type: "number", required: true }],
  },
];

export const modelCrowdCapabilities = [
  { code: "churn_risk", label: "流失预测模型", aliases: ["流失", "召回", "流失预测"] },
  { code: "repurchase_propensity", label: "复购倾向模型", aliases: ["复购概率", "复购倾向", "高潜复购"] },
  { code: "high_value_potential", label: "高潜价值模型", aliases: ["高潜", "高价值潜力", "价值预测"] },
];

export const presetCrowdSkills = [
  {
    code: "repurchase_crowd",
    label: "复购人群 Skill",
    aliases: ["复购人群", "老客复购", "复购运营"],
    description: "近 30 天购买且近 7 天活跃的高价值用户。",
  },
  {
    code: "new_user_activation",
    label: "新客激活 Skill",
    aliases: ["新客激活", "新用户激活", "首购转化"],
    description: "注册 30 天内未首购，但近期活跃的新用户。",
  },
  {
    code: "category_recall",
    label: "品类召回 Skill",
    aliases: ["品类召回", "沉睡召回", "类目召回"],
    description: "曾经购买指定品类但近期未购买的用户。",
  },
];

export const historicalRuleKnowledgeBase = [
  {
    keywords: ["手机", "小米", "苹果"],
    tagCode: "category_preference",
    params: { categories: ["digital"] },
    reason: "历史人群中手机、苹果、小米通常归属数码偏好。",
  },
  {
    keywords: ["高价值", "核心"],
    tagCode: "user_level",
    params: { levels: ["A"] },
    reason: "历史高价值人群默认映射 A 级用户。",
  },
];
