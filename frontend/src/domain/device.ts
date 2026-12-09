import { listRows, saveRows } from '@/data/local-store'
import type { EntryRow } from '@/data/types'
import {
  calibrationsForDevice,
  canDeviceEnterPatrol,
  deviceUsageStatus,
  reviewDevice,
  reviewTimelineForDevice,
  traceByDeviceCode,
  DEVICE_REVIEW_AT_FIELD,
  DEVICE_REVIEW_CAL_FIELD,
  DEVICE_REVIEW_FIELD,
  DEVICE_USAGE_FIELD,
} from './calibration-flow'

export const MODULE = 'device'
export const ENTITY = '监测设备'
export const NAME = '监测设备'
export const OPERATION_TERM = "登记设备"
export const FIELDS = ["设备编号", "校准日期", "下次维护", "登记编号", "负责人", "生效版本", "附注"]
export const REQUIRED_FIELDS = ["设备编号", "校准日期", "下次维护"]
export const STATUS_ORDER = ["草稿", "待确认", "已确认", "已撤回"]
export const ACTION_RULES: Record<string, string> = {"登记设备": "已确认", "提交确认": "待确认", "撤回记录": "已撤回"}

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

/** 检查设备是否已过期未校准（消费者：device→自身时间计算） */
export function isMaintenanceOverdue(deviceRow: EntryRow): boolean {
  const nextMaintenance = String(deviceRow['下次维护'] || '')
  if (!nextMaintenance) return false
  const date = new Date(nextMaintenance)
  if (isNaN(date.getTime())) return false
  return date < new Date()
}

/** 获取设备关联的标样核查记录（消费者：device→calibration） */
export function getCalibrationsForDevice(deviceCode: string): EntryRow[] {
  return calibrationsForDevice(deviceCode)
}

/** 设备到期时自动生成班次交班待办（写入者：device→handover） */
export function createHandoverTodoForOverdueDevice(deviceRow: EntryRow): void {
  if (!isMaintenanceOverdue(deviceRow)) return
  const handoverRows = listRows('handover')
  const id = Math.max(0, ...handoverRows.map((r) => Number(r.id) || 0)) + 1
  const todo: EntryRow = {
    id,
    status: '草稿',
    pending: true,
    abnormal: true,
    交班人员: String(deviceRow['负责人'] || '设备管理员'),
    接班人员: '维护班组',
    待办事项: `设备 ${deviceRow['设备编号']} 已过期未维护，校准日期：${deviceRow['校准日期']}，下次维护：${deviceRow['下次维护']}`,
    登记编号: `HAND-${String(id).padStart(4, '0')}`,
    负责人: String(deviceRow['负责人'] || '设备管理员'),
    生效版本: `v1.${id}`,
    附注: `由设备#${deviceRow.id}自动生成`,
  }
  saveRows('handover', [...handoverRows, todo])
}

// === 标样复核回写后的设备台账能力 ===

export {
  reviewDevice,
  reviewTimelineForDevice,
  traceByDeviceCode,
  canDeviceEnterPatrol,
  deviceUsageStatus,
  DEVICE_REVIEW_AT_FIELD,
  DEVICE_REVIEW_CAL_FIELD,
  DEVICE_REVIEW_FIELD,
  DEVICE_USAGE_FIELD,
}
