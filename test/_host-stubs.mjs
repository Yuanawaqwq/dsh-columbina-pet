// 宿主入口测试只替换 DSH 提供的三个 peer。应用、路由、配置和状态存储均使用发布代码。
const peers = new Set(["dsh-credentials", "dsh-home-paths", "dsh-llm"].map(name => "@deepseek-ai/" + name));
export function resolve(id, context, next) {
	if (peers.has(id)) return { url: import.meta.url, shortCircuit: true };
	return next(id, context);
}

export const resolveDshHome = () => process.env.DSH_HOME;
export const credentialRef = () => { throw new Error("test must not read credentials"); };
export const ReasoningEffortId = id => id;
export const createUserMessage = message => message;
export const createAssistantMessage = message => message;
export class BlockAssembler {
	text = "";
	push(chunk) {
		if (chunk.type === "text-delta") this.text += chunk.text;
		if (chunk.type === "finish") this.finish = chunk.reason;
	}
	blocks() { return [{ type: "text", text: this.text }]; }
}
