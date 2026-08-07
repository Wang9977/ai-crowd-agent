import type { ProtocolNode } from "../types";

export interface CrowdCreationResult {
  crowdId: string;
  estimatedUsers: number;
  status: "created";
}

// 预估人群接口
export function estimateCrowdSize(protocol: ProtocolNode[]) {
  const tagCount = protocol.filter((node) => node.type === 2).length;
  return Math.max(18600, 168000 - tagCount * 27400);
}
//创建人群接口
export function createCrowd(protocol: ProtocolNode[]): CrowdCreationResult {
  return {
    crowdId: `crowd_${Date.now().toString(36)}`,
    estimatedUsers: estimateCrowdSize(protocol),
    status: "created",
  };
}
