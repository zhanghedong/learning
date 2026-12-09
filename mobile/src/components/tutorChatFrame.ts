interface TutorFrameIdentity {
  client_msg_id?: string;
  task_id?: string;
}

export function matchesTutorRequest(
  frame: TutorFrameIdentity,
  clientMsgId: string,
  taskId: string,
): boolean {
  if (!clientMsgId) return false;
  if (frame.client_msg_id && frame.client_msg_id !== clientMsgId) return false;
  if (taskId && frame.task_id && frame.task_id !== taskId) return false;
  return frame.client_msg_id === clientMsgId || Boolean(taskId && frame.task_id === taskId);
}
