import { listRows, saveRows } from '@/data/local-store'
import type { EntryRow } from '@/data/types'
import { patrolAvailability, isSameDevice, PATROL_DEVICE_FIELD } from './calibration-flow'

export const MODULE = 'handover'
export const ENTITY = '班次交班'
export const NAME = '班次交班'
export const OPERATION_TERM = "确认交班"
export const FIELDS = ["交班人员", "接班人员", "待办事项", "登记编号", "负责人", "生效版本", "附注"]
export const REQUIRED_FIELDS = ["交班人员", "接班人员", "待办事项"]
export const STATUS_ORDER = ["草稿", "待确认", "已确认", "已撤回"]
export const ACTION_RULES: Record<string, string> = {"确认交班": "已确认", "提交确认": "待确认", "撤回记录": "已撤回"}

export function validate(values: Record<string, string>): string[] {
  return REQUIRED_FIELDS.filter((field) => !values[field]?.trim())
}

export function actionTarget(action: string): string | undefined {
  return ACTION_RULES[action]
}

export function domainSnapshot(rows: EntryRow[]) {
  return {
    module: MODULE,
    entity: ENTITY,
    artifact: `${ENTITY}状态记录`,
    count: rows.length,
    abnormal: rows.filter((row) => row.abnormal).length,
    byStatus: Object.fromEntries(
      STATUS_ORDER.map((status) => [status, rows.filter((row) => row.status === status).length]),
    ),
  }
}

// === 跨模块业务逻辑 ===

/** 获取交班人员的未处理超标报警（消费者：handover→alert） */
export function getUnresolvedAlertsForHandover(personName: string): EntryRow[] {
  return listRows('alert').filter((r) =>
    String(r['通知对象']).includes(personName) && r.pending
  )
}

/** 获取交班人员的设备维护提醒（消费者：handover→device） */
export function getDevicesForHandover(personName: string): EntryRow[] {
  return listRows('device').filter((r) =>
    String(r['负责人']).includes(personName) && r.pending
  )
}

/** 获取待审核列表（消费者：handover→audit） */
export function getPendingAuditsForHandover(): EntryRow[] {
  return listRows('audit').filter((r) => r.pending)
}

/** 交班确认时汇总所有待办（消费者-转换者：handover→多模块聚合） */
export function handoverSummaryForPerson(personName: string) {
  const alerts = getUnresolvedAlertsForHandover(personName)
  const devices = getDevicesForHandover(personName)
  const audits = getPendingAuditsForHandover()

  return {
    personName,
    unmatchedAlerts: alerts.length,
    unmatchedDevices: devices.length,
    pendingAudits: audits.length,
    totalPendingItems: alerts.length + devices.length + audits.length,
  }
}

/** 交班后自动生成对接人巡检提醒（写入者：handover→patrol 间接通知） */
export function generateHandoverPatrolReminder(handoverRow: EntryRow): { message: string; affectedDevices: number } {
  const devices = getDevicesForHandover(String(handoverRow['交班人员'] || ''))
  const overdueDevices = devices.filter((d) => {
    try { return new Date(String(d['下次维护'] || '')) < new Date() } catch { return false }
  })
  return {
    message: overdueDevices.length > 0
      ? `接班后需优先巡检 ${overdueDevices.length} 台超期设备`
      : '无超期设备，按常规路径巡查',
    affectedDevices: overdueDevices.length,
  }
}

/**
 * 接班后从原交班事项解析涉及的设备编号（待办事项里出现的设备编号）。
 */
export function devicesFromHandoverTodo(handoverRow: EntryRow): string[] {
  const todo = String(handoverRow['待办事项'] || '')
  const codes: string[] = []
  for (const device of listRows('device')) {
    const code = String(device['设备编号'] || '')
    if (code && todo.includes(code)) codes.push(code)
  }
  return [...new Set(codes)]
}

/**
 * 接班视角：原交班安排的每条巡检此刻能办哪一项。
 * 已完成的巡检照常查回；未开始的巡检按设备核查结论与暂停状态给出可办项。
 */
export function actionablePatrolsAfterHandover(handoverRow: EntryRow): Array<{
  patrol: EntryRow
  deviceCode: string
  available: boolean
  reason: string
  finished: boolean
}> {
  const deviceCodes = devicesFromHandoverTodo(handoverRow)
  const patrols = listRows('patrol').filter((patrol) => {
    const linked = String(patrol[PATROL_DEVICE_FIELD] || '')
    return deviceCodes.some((code) => isSameDevice(code, linked))
  })
  return patrols.map((patrol) => {
    const finished = patrol.status === '已确认'
    const state = patrolAvailability(patrol)
    return {
      patrol,
      deviceCode: String(patrol[PATROL_DEVICE_FIELD] || ''),
      available: finished ? false : state.available,
      reason: finished ? '巡检已完成，结果可查回' : state.reason,
      finished,
    }
  })
}