// The desktop helper runs Rig's state machine. Model streaming and execution
// of document tools stay in this plugin and continue through the host SDK.
export async function openRig(sdk, tools, preference) {
  if (preference === 'javascript') return null;
  let backend;
  try {
    backend = await sdk.process.connect('app:infinite-agent-rig');
  } catch (error) {
    if (preference !== 'rig') return null;
    throw new Error(`无法启动 Rig 后台：${error.message}`);
  }
  try {
    let step = await backend.request('agent.start', [tools.map(tool => tool.function.name)]);
    return {
      dispose: () => backend.dispose(),
      beforeModel(turn, messages) {
        if (step.kind !== 'model' || step.turn !== turn || !Array.isArray(step.messages)) {
          throw new Error('Rig 后台返回了无效的模型轮次');
        }
        messages.push(...step.messages);
      },
      async model(content, calls, finishing) {
        step = await backend.request('agent.model', [content, calls, finishing]);
        if (!calls.length) {
          if (step.kind !== 'done' || typeof step.content !== 'string') throw new Error('Rig 后台未返回最终回复');
          return step.content;
        }
        if (step.kind === 'model') return new Map(); // Rig settled all calls itself.
        if (step.kind !== 'tools' || !Array.isArray(step.calls)) throw new Error('Rig 后台返回了无效的工具轮次');
        return new Map(step.calls.map(({ id, execute }) => [id, execute === true]));
      },
      async results(results) {
        if (step.kind === 'tools') step = await backend.request('agent.results', [results]);
      },
    };
  } catch (error) {
    backend.dispose();
    throw error;
  }
}
