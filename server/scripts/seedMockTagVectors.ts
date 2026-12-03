import "dotenv/config";
import type { TagDefinition } from "../../src/agent/types";
import { rebuildDailyTagVectorSnapshot } from "../vectorTagStore";

const domains = [
  ["数码", "手机、电脑及智能设备"],
  ["家电", "冰箱、空调及厨房电器"],
  ["美妆", "护肤、彩妆及个人护理"],
  ["母婴", "奶粉、纸尿裤及儿童用品"],
  ["食品", "生鲜、零食及饮料"],
  ["服饰", "男装、女装及运动服饰"],
  ["家居", "家具、家纺及家庭清洁"],
  ["汽车", "汽车用品、保养及配件"],
  ["图书", "图书、教育及数字阅读"],
  ["宠物", "宠物食品、用品及医疗服务"],
] as const;

const behaviors = [
  ["浏览", "浏览或访问过相关商品详情页"],
  ["搜索", "主动搜索过相关商品关键词"],
  ["加购", "将相关商品加入过购物车"],
  ["收藏", "收藏或关注过相关商品"],
  ["购买", "下单并购买过相关商品"],
  ["复购", "在不同订单中重复购买相关商品"],
  ["高消费", "在相关商品上的累计消费金额较高"],
  ["价格敏感", "频繁查看优惠、降价或促销商品"],
  ["品牌偏好", "对相关领域的特定品牌表现出稳定偏好"],
  ["流失风险", "曾对相关商品活跃但近期互动显著下降"],
] as const;

function makeMockTags(): TagDefinition[] {
  return domains.flatMap(([domain, domainDescription], domainIndex) =>
    behaviors.map(([behavior, behaviorDescription], behaviorIndex) => ({
      tagId: `mock_tag_${String(domainIndex + 1).padStart(2, "0")}_${String(behaviorIndex + 1).padStart(2, "0")}`,
      tagCode: `mock_${domainIndex + 1}_${behaviorIndex + 1}`,
      label: `${domain}${behavior}用户`,
      aliases: [`${domain}${behavior}`, `${behavior}${domain}`],
      description: `识别${domainDescription}领域中，${behaviorDescription}的用户群体。`,
      componentType: "behaviorTag" as const,
      params: [{ key: "timeRange", label: "时间范围", type: "dateRange" as const, required: true }],
    })),
  );
}

const tags = makeMockTags();
if (tags.length !== 100 || new Set(tags.map((tag) => tag.tagCode)).size !== 100) throw new Error("mock_tag_generation_failed");

const result = await rebuildDailyTagVectorSnapshot(tags, new Date(), { force: true });
console.log(JSON.stringify({ ok: true, generated: tags.length, ...result }, null, 2));
