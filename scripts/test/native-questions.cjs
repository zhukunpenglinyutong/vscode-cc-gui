const { randomUUID } = require('node:crypto');

module.exports = function questions(send, notify, complete) {
  let pending;
  return {
    start(text, threadId, turnId) {
      const itemId = randomUUID();
      if (/async/.test(text) && process.env.CCGUI_OFFLINE_PREVIEW !== 'legacy') {
        notify('item/completed', {item:{id:itemId, type:'agentMessage', delivery:'async',
          questions:[{title:'请选择颜色', options:['蓝','绿']}]}});
        if (/late/.test(text)) complete('请稍后回答');
        return true;
      }
      if (!/ask|approve/.test(text)) return false;
      const ask = /ask/.test(text);
      pending = { id:randomUUID(), ask };
      send({id:pending.id, method: ask ? 'item/tool/requestUserInput' : 'item/commandExecution/requestApproval',
        params:{threadId,turnId,itemId,...(ask
          ? {questions:[{id:'color',header:'颜色',question:'请选择颜色',options:[{label:'蓝',description:'Blue'},{label:'绿',description:'Green'}]}]}
          : {command:'echo offline',cwd:process.cwd(),reason:'仅模拟，不执行'})}});
      return true;
    },
    reply(frame) {
      if (frame.method === 'turn/steer') {
        send({id:frame.id,result:{turnId:frame.params.expectedTurnId}});
        complete('异步已回答');
        return true;
      }
      if (!pending || pending.id !== frame.id) return false;
      const {ask} = pending;
      pending = null;
      complete(frame.error ? '问题已关闭' : ask ? '同步已回答' :
        String(frame.result?.decision).startsWith('accept') ? '已允许' : '已拒绝');
      return true;
    },
  };
};
