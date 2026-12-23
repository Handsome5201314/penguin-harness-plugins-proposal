import { apiGet, apiSend, nativeMove, nativeProgress, nativeResult, ticketBase } from "./api.js";
import type { Settings, AssignmentRow, ExecutorView, NativeTicket } from "./types.js";

interface Plan {
  parent:string; title:string; key:string; goal:string; criteria:string;
  ticketId:string|null; status:string|null;
}

/**
 * Automatic dispatch belongs to the signed-in page that created the assignment with an explicit
 * helper grant. It is not a server-side scheduler: another page, a closed browser, a changed
 * grant or an offline helper must not inherit the right to create an organization ticket.
 */
export function autoDispatchTarget(
  row:AssignmentRow,
  executors:ExecutorView[],
  authorizedHelperId:string,
  savedHelperId:string|null,
  visible:boolean,
):string|null {
  const c=row.collaboration;
  if (!visible || row.status!=="waiting" || !row.helperId || !c || c.childId || c.outcome) return null;
  if (authorizedHelperId!==row.helperId || savedHelperId!==row.helperId) return null;
  return executors.some(e=>e.id===row.helperId && e.kind==="workbuddy" && e.status==="active" && e.online)
    ? row.helperId
    : null;
}

// Only a signed-in project member can create the native ticket. The helper never receives
// project credentials. The gateway serializes competing tabs, and finds an existing slug on retry.
export async function dispatchHelp(settings:Settings, row:AssignmentRow, executorId:string, auto=false) {
  const {plan}=await apiSend<{plan:Plan}>("/assignments/"+row.id+"/prepare-help",
    {expectedVersion:row.version, executorId, auto});
  let ticketId=plan.ticketId;
  if (!ticketId) {
    const response=await fetch(ticketBase(settings),{method:"POST",headers:{"content-type":"application/json"},
      redirect:"error",body:JSON.stringify({parent:plan.parent,slug:plan.key,title:plan.title,goal:plan.goal,
        acceptanceCriteria:plan.criteria})});
    if (!response.ok) throw new Error("创建原生子单失败，核对登录状态后重试。");
    const data=await response.json();
    ticketId=data.ticketId??data.ticket?.ticketId;
  }
  if (!ticketId || !ticketId.endsWith("-"+plan.key)) throw new Error("未能确认原生子单编号，请核对原单。");
  if (!plan.status || plan.status==="proposed") {
    // PenguinHarness appends a non-empty move reason to the ticket's result. Keep the
    // result reserved for the helper's actual deliverable and record the handoff separately.
    await nativeMove(settings,ticketId,"in_progress","");
    await nativeProgress(settings,ticketId,"协作执行 · "+plan.parent);
  }
  await apiSend("/assignments",{ticketId,executorId,note:"协作子单 · "+plan.parent,link:{id:row.id,key:plan.key}});
}

const clean=(value:string)=>value.trim().replace(/\r\n/g,"\n");
export function matches(row:AssignmentRow,t:NativeTicket) {
  const summary=clean(row.result?.summary??"");
  const result=clean(t.result);
  return !!summary && (summary===result || result.startsWith(summary+"\n\n验收备注："));
}

// Each step can be retried independently. Never overwrite a different native result.
export async function closeLoop(settings:Settings, row:AssignmentRow, note:string) {
  const {assignments}=await apiGet<{assignments:AssignmentRow[]}>("/assignments");
  const live=assignments.find(a=>a.id===row.id);
  if (!live?.result || live.version!==row.version || !["submitted","accepted"].includes(live.status))
    throw new Error("任务已变化，请重新打开并核对。");
  if (!live.claimedAt || !live.submittedAt || !(Date.parse(live.claimedAt) <= Date.parse(live.submittedAt)))
    throw new Error("领取、提交记录不完整，需人工核对。");
  const {tickets,error}=await apiGet<{tickets:NativeTicket[];error:string|null}>("/tickets");
  const ticket=tickets.find(t=>t.ticketId===live.ticketId);
  if (error || tickets.filter(t=>t.ticketId===live.ticketId).length!==1 || !ticket || ["rejected","cancelled"].includes(ticket.status)) throw new Error("原生工单不可用。");
  const text=clean(live.result.summary);
  if (!text) throw new Error("没有可回写的成果。");
  if (ticket.result.trim() && !matches(live,ticket)) throw new Error("原单已有不同成果，已保留原文。请在原生工单核对后再确认。");
  if (!ticket.result.trim()) {
    const approved=live.status==="accepted" ? [...live.feedback].reverse().find(f=>f.decision==="accept")?.note??"" : note;
    await nativeResult(settings,live.ticketId,[text,approved.trim()].filter(Boolean).join("\n\n验收备注："));
  }
  if (ticket.status!=="done") await nativeMove(settings,live.ticketId,"done","");
  await apiSend("/assignments/"+row.id+"/accept",{note,expectedVersion:row.version,actor:"user:console"});
}
