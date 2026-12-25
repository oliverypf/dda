import { notificationManager } from '@kit.NotificationKit';
import { NoticePolicy } from '@dda/workbench-shared';

export interface WorkbenchNotice {
  kind: string; // 'approval_required' | 'clarification_required' | 'task_completed' | 'task_failed' | 'schedule_completed' | 'schedule_failed'
  title: string;
  body: string;
  threadId?: string;
  dedupeKey: string;
}

const noticePolicy: NoticePolicy = new NoticePolicy(12000);
let nextNotificationId: number = 2001;

export async function deliverWorkbenchNotice(notice: WorkbenchNotice, enabled: boolean = true): Promise<boolean> {
  if (!enabled) { return false; }
  if (!noticePolicy.shouldDeliverNotice(notice.kind, notice.dedupeKey)) {
    return false;
  }
  const title = (notice.title ?? '').trim().slice(0, 80) || 'dda 工作台提醒';
  const body = (notice.body ?? '').trim().slice(0, 240);
  if (!body) { return false; }
  try {
    const allowed = await notificationManager.isNotificationEnabled();
    if (!allowed) {
      return false;
    }
    const req: notificationManager.NotificationRequest = {
      id: nextNotificationId++,
      notificationSlotType: notificationManager.SlotType.SERVICE_INFORMATION,
      content: {
        notificationContentType: notificationManager.ContentType.NOTIFICATION_CONTENT_BASIC_TEXT,
        normal: {
          title: title,
          text: body
        }
      }
    };
    await notificationManager.publish(req);
    return true;
  } catch (_) {
    return false;
  }
}

export async function requestNotificationPermissionBestEffort(): Promise<boolean> {
  try {
    const enabled = await notificationManager.isNotificationEnabled();
    if (enabled) { return true; }
    await notificationManager.requestEnableNotification();
    return await notificationManager.isNotificationEnabled();
  } catch (_) {
    return false;
  }
}
