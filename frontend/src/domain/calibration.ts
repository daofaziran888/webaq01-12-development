import { listRows, saveRows } from '@/data/local-store'
import type { EntryRow } from '@/data/types'
import {
  completeCalibrationReview,
  createAlertForCalibration,
  devicesForCalibration,
  isAbnormalResult,
  writeReviewToDevices,
} from './calibration-flow'

export const MODULE = 'calibration'
export const ENTITY = '标样核查'
export const NAME = '标样核查'
export const OPERATION_TERM = "完成核查"
export const FIELDS = ["标样编号", "标样浓度", "核查结果", "登记编号", "负责人", "生效版本", "附注"]
export const REQUIRED_FIELDS = ["标样编号", "标样浓度", "核查结果"]
export const STATUS_ORDER = ["草稿", "待确认", "已确认", "已撤回"]
export const ACTION_RULES: Record<string, string> = {"完成核查": "已确认", "提交确认": "待确认", "撤回记录": "已撤回"}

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

// === 跨模块业务逻辑（实现集中在 calibration-flow，此处保留领域入口） ===

/** 获取标样关联的监测设备（消费者：calibration→device） */
export function getDeviceForCalibration(calCode: string): EntryRow[] {
  return devicesForCalibration(calCode)
}

/** 获取标样关联的样品流转（消费者：calibration→transfer） */
export function getTransferForCalibration(calCode: string): EntryRow[] {
  return listRows('transfer').filter((r) =>
    String(r['样品编号']).includes(calCode.substring(4, 8))
  )
}

/** 核查结果异常时触发报警（写入者：calibration→alert，同核查重复确认幂等） */
export function checkCalibrationAndAlert(calRow: EntryRow): EntryRow | null {
  return createAlertForCalibration(calRow).alert
}

/**
 * 核查确认后把办理依据回写设备台账（写入者：calibration→device 反馈）。
 * 结论、办理时间、使用资格都落到设备记录上，下一班凭设备编号即可查回。
 */
export function updateDeviceOnCalibration(calRow: EntryRow): { deviceCount: number; message: string } {
  const { devices } = writeReviewToDevices(calRow)
  return {
    deviceCount: devices.length,
    message: devices.length > 0
      ? `关联设备 ${devices.map((d) => d['设备编号']).join('、')} 已完成备查并回写核查结论`
      : '无关联设备',
  }
}

/** 确认一份标样核查的完整编排：幂等报警 + 台账回写 + 巡检冲突标记 */
export function confirmCalibration(calRow: EntryRow) {
  const result = completeCalibrationReview(calRow)
  // 办理时点同时落到核查记录自身，便于后续追溯
  const rows = listRows(MODULE)
  const index = rows.findIndex((row) => Number(row.id) === Number(calRow.id))
  if (index >= 0) {
    const next = [...rows]
    next[index] = { ...next[index], 核查办理时间: result.reviewedAt }
    saveRows(MODULE, next)
  }
  return result
}

/** 标样核查完成率统计（转换者：calibration→按状态聚合） */
export function calibrationCompletionRate(): { total: number; completed: number; pending: number; rate: number } {
  const recs = listRows('calibration')
  const completed = recs.filter((r) => r.status === '已确认').length
  return {
    total: recs.length,
    completed,
    pending: recs.filter((r) => r.status !== '已确认').length,
    rate: recs.length > 0 ? completed / recs.length : 0,
  }
}

export { isAbnormalResult }
