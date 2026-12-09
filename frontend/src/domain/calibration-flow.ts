/**
 * 标样复核跨模块流程（calibration → alert / device / patrol / handover）
 *
 * 设计要点：
 * - 核查结论回写设备台账，设备管理员能凭报警或设备编号查到实际核查；
 * - 同一核查记录并发确认只产生一份关联报警（幂等）；
 * - 异常设备的待用资格被冻结，巡检入口显示此刻实际可办项；
 * - 交班接手后再确认的异常核查，冲突时已接手未开始的巡检可带异常说明继续或暂停复核；
 * - 所有脚本动作带时点日志，便于按「先接班、再确认」核对真实请求顺序。
 */
import { listRows, saveRows } from '@/data/local-store'
import type { EntryRow } from '@/data/types'

// === 常量 ===

/** 异常核查结论的关键字（与历史触发口径保持一致） */
export const ABNORMAL_KEYWORDS = ['异常', '不合格', '偏差']

/** 台账上标记设备是否具备待用资格的字段 */
export const DEVICE_USAGE_FIELD = '使用资格'
/** 台账上最近一次标样核查结论的办理依据 */
export const DEVICE_REVIEW_FIELD = '核查结论'
/** 台账上关联标样核查编号 */
export const DEVICE_REVIEW_CAL_FIELD = '关联核查编号'
/** 台账上最近一次核查办理时间 */
export const DEVICE_REVIEW_AT_FIELD = '核查办理时间'

/** 巡检（巡查路径）上关联的设备编号 */
export const PATROL_DEVICE_FIELD = '关联设备编号'
/** 巡检的暂停状态 */
export const PATROL_HOLD_FIELD = '暂停状态'
/** 巡检携带的异常说明 */
export const PATROL_NOTE_FIELD = '异常说明'

/** 报警侧用于幂等判重的关联核查编号字段 */
export const ALERT_CAL_FIELD = '关联核查编号'

const USAGE_OK = '合格待用'
const USAGE_FROZEN = '暂停待用'
const HOLD_PAUSED = '待同班次复核'
const HOLD_CONTINUE = '带异常说明继续'

// === 基础工具 ===

export function isAbnormalResult(result: unknown): boolean {
  const text = String(result ?? '')
  return ABNORMAL_KEYWORDS.some((keyword) => text.includes(keyword))
}

/** 取编号里的数字序列（CAL-78、CALI-0078、DEVI-0078 → 78） */
export function serialOf(code: unknown): number | null {
  const match = String(code ?? '').match(/(\d+)\s*$/)
  return match ? Number(match[1]) : null
}

/** 标样编号与设备编号是否指向同一台设备：数字序号相等，或编号互为后缀 */
export function isSameDevice(calCode: unknown, deviceCode: unknown): boolean {
  const cal = String(calCode ?? '').trim()
  const dev = String(deviceCode ?? '').trim()
  if (!cal || !dev) return false
  const calSerial = serialOf(cal)
  const devSerial = serialOf(dev)
  if (calSerial !== null && devSerial !== null) return calSerial === devSerial
  return cal.endsWith(dev) || dev.endsWith(cal)
}

/** 取一份记录当前时刻的 ISO 时点（脚本请求时点） */
export function nowStamp(): string {
  return new Date().toISOString()
}

// === 请求时点日志 ===

type RequestEntry = { seq: number; at: string; module: string; action: string; id: number | null }

const REQUEST_LOG_KEY = 'calibration-flow:request-log'
let requestSeq = 0

export function logRequest(module: string, action: string, id: number | null): RequestEntry {
  const entry: RequestEntry = { seq: ++requestSeq, at: nowStamp(), module, action, id }
  const history = readRequestLog()
  history.push(entry)
  if (history.length > 200) history.splice(0, history.length - 200)
  writeRequestLog(history)
  return entry
}

export function readRequestLog(): RequestEntry[] {
  if (typeof window === 'undefined' || !window.localStorage) return []
  try {
    return JSON.parse(window.localStorage.getItem(REQUEST_LOG_KEY) ?? '[]') as RequestEntry[]
  } catch {
    return []
  }
}

export function lastRequest(): RequestEntry | null {
  const history = readRequestLog()
  return history.length ? history[history.length - 1] : null
}

export function clearRequestLog(): void {
  writeRequestLog([])
}

function writeRequestLog(history: RequestEntry[]): void {
  if (typeof window !== 'undefined' && window.localStorage) {
    window.localStorage.setItem(REQUEST_LOG_KEY, JSON.stringify(history))
  }
}

// === 设备关联 ===

/** 标样核查关联的监测设备（编号序号一致即视为同设备） */
export function devicesForCalibration(calCode: unknown): EntryRow[] {
  return listRows('device').filter((device) => isSameDevice(calCode, device['设备编号']))
}

/** 设备关联的标样核查记录（含已确认与未确认，按 id 升序） */
export function calibrationsForDevice(deviceCode: unknown): EntryRow[] {
  return listRows('calibration')
    .filter((row) => isSameDevice(row['标样编号'], deviceCode))
    .sort((a, b) => Number(a.id) - Number(b.id))
}

// === 报警（幂等） ===

function alertKey(calRow: EntryRow): string {
  return String(calRow.id)
}

/** 已存在同一核查触发的报警时直接复用，保证并发确认只生成一份关联报警 */
export function findAlertForCalibration(calRow: EntryRow): EntryRow | null {
  const key = alertKey(calRow)
  const linked = listRows('alert').find((row) => String(row[ALERT_CAL_FIELD] ?? '') === key)
  if (linked) return linked
  // 兼容历史数据：老报警只在附注里写了「由标样核查#id触发」
  return listRows('alert').find((row) => String(row['附注'] ?? '').includes(`标样核查#${calRow.id}触发`)) ?? null
}

export function createAlertForCalibration(calRow: EntryRow): { alert: EntryRow | null; created: boolean } {
  if (!isAbnormalResult(calRow['核查结果'])) return { alert: null, created: false }
  const existing = findAlertForCalibration(calRow)
  if (existing) return { alert: existing, created: false }

  const alertRows = listRows('alert')
  const id = Math.max(0, ...alertRows.map((row) => Number(row.id) || 0)) + 1
  const result = String(calRow['核查结果'] || '')
  const alert: EntryRow = {
    id,
    status: '草稿',
    pending: true,
    abnormal: true,
    监测项目: `标样核查-${calRow['标样编号']}`,
    超标倍数: `核查结果：${result}（标样浓度：${calRow['标样浓度']}）`,
    通知对象: String(calRow['负责人'] || '质控主管'),
    登记编号: `ALRT-${String(id).padStart(4, '0')}`,
    负责人: String(calRow['负责人'] || '系统'),
    生效版本: `v1.${id}`,
    附注: `由标样核查#${calRow.id}触发`,
    [ALERT_CAL_FIELD]: alertKey(calRow),
  }
  saveRows('alert', [...alertRows, alert])
  logRequest('alert', '生成关联报警', id)
  return { alert, created: true }
}

// === 设备台账回写 ===

export type DeviceReview = {
  calibrationId: number
  calCode: string
  result: string
  abnormal: boolean
  reviewedAt: string
  reviewer: string
}

/** 把核查结论回写设备台账：办理依据、使用资格、关联核查编号、办理时间 */
export function writeReviewToDevices(calRow: EntryRow): { devices: EntryRow[]; updated: number; reviewedAt: string } {
  const abnormal = isAbnormalResult(calRow['核查结果'])
  const reviewedAt = nowStamp()
  const devices = listRows('device')
  const targets = devicesForCalibration(calRow['标样编号'])
  const targetIds = new Set(targets.map((device) => device.id))
  let updated = 0
  const next = devices.map((device) => {
    if (!targetIds.has(device.id)) return device
    updated += 1
    return {
      ...device,
      [DEVICE_REVIEW_CAL_FIELD]: String(calRow['标样编号'] ?? ''),
      [DEVICE_REVIEW_FIELD]: String(calRow['核查结果'] ?? ''),
      [DEVICE_REVIEW_AT_FIELD]: reviewedAt,
      [DEVICE_USAGE_FIELD]: abnormal ? USAGE_FROZEN : USAGE_OK,
      abnormal: abnormal ? true : device.abnormal,
    }
  })
  saveRows('device', next)
  logRequest('device', abnormal ? '回写异常核查并冻结待用' : '回写合格核查', calRow.id as number)
  return { devices: next.filter((device) => targetIds.has(device.id)), updated, reviewedAt }
}

/** 设备当前的使用资格（没有办理依据时默认合格待用） */
export function deviceUsageStatus(device: EntryRow): string {
  return String(device[DEVICE_USAGE_FIELD] || USAGE_OK)
}

/** 设备是否还能进入原巡检：异常核查回写后冻结，合格设备不受影响 */
export function canDeviceEnterPatrol(device: EntryRow): boolean {
  return deviceUsageStatus(device) !== USAGE_FROZEN
}

/** 设备管理员复核设备：合格恢复待用，异常保持冻结并记录复核意见 */
export function reviewDevice(deviceId: number, conclusion: string): ActionOutcome {
  const devices = listRows('device')
  const index = devices.findIndex((device) => Number(device.id) === deviceId)
  if (index < 0) return { ok: false, message: `没有找到编号为 ${deviceId} 的监测设备` }

  const abnormal = isAbnormalResult(conclusion)
  const device = devices[index]
  const reviewedAt = nowStamp()
  const updated: EntryRow = {
    ...device,
    [DEVICE_REVIEW_FIELD]: conclusion,
    [DEVICE_REVIEW_AT_FIELD]: reviewedAt,
    [DEVICE_USAGE_FIELD]: abnormal ? USAGE_FROZEN : USAGE_OK,
    abnormal: abnormal ? true : device.abnormal,
  }
  const next = [...devices]
  next[index] = updated
  saveRows('device', next)
  logRequest('device', '设备复核', deviceId)

  if (!abnormal) releasePatrolHoldsForDevice(String(updated['设备编号'] ?? ''))
  return {
    ok: true,
    message: abnormal
      ? `设备 ${updated['设备编号']} 复核仍异常，保持「${USAGE_FROZEN}」`
      : `设备 ${updated['设备编号']} 复核合格，已恢复「${USAGE_OK}」`,
  }
}

type ActionOutcome = { ok: boolean; message: string }

// === 巡检（巡查路径）联动 ===

/** 一条巡检当前是否可用：被暂停复核则不可办，其余（含带异常说明继续）可办 */
export function patrolAvailability(patrol: EntryRow): { available: boolean; reason: string } {
  if (String(patrol[PATROL_HOLD_FIELD] ?? '') === HOLD_PAUSED) {
    return { available: false, reason: HOLD_PAUSED }
  }
  const linkedDevice = listRows('device').find((device) =>
    isSameDevice(device['设备编号'], patrol[PATROL_DEVICE_FIELD]),
  )
  if (linkedDevice && !canDeviceEnterPatrol(linkedDevice)) {
    return {
      available: false,
      reason: `关联设备 ${linkedDevice['设备编号']} 核查异常（${linkedDevice[DEVICE_REVIEW_FIELD] || '暂无结论'}），已暂停待用`,
    }
  }
  if (String(patrol[PATROL_HOLD_FIELD] ?? '') === HOLD_CONTINUE) {
    return { available: true, reason: HOLD_CONTINUE }
  }
  return { available: true, reason: '可按原安排巡检' }
}

/** 给已接手但未开始的巡检挂异常说明：选择继续办理或暂停由同班次复核 */
export function attachPatrolHold(patrolId: number, mode: 'continue' | 'pause', note: string): ActionOutcome {
  const rows = listRows('patrol')
  const index = rows.findIndex((row) => Number(row.id) === patrolId)
  if (index < 0) return { ok: false, message: `没有找到编号为 ${patrolId} 的巡查路径` }
  const hold = mode === 'pause' ? HOLD_PAUSED : HOLD_CONTINUE
  const updated: EntryRow = {
    ...rows[index],
    [PATROL_HOLD_FIELD]: hold,
    [PATROL_NOTE_FIELD]: note,
  }
  const next = [...rows]
  next[index] = updated
  saveRows('patrol', next)
  logRequest('patrol', hold, patrolId)
  return { ok: true, message: hold === HOLD_PAUSED ? '巡检已暂停，等待同班次复核' : '巡检带异常说明继续办理' }
}

/** 设备恢复合格后解除其名下巡检的暂停 */
export function releasePatrolHoldsForDevice(deviceCode: string): number {
  const rows = listRows('patrol')
  let released = 0
  const next = rows.map((row) => {
    if (!isSameDevice(deviceCode, row[PATROL_DEVICE_FIELD])) return row
    if (String(row[PATROL_HOLD_FIELD] ?? '') === '') return row
    released += 1
    const clone = { ...row }
    delete clone[PATROL_HOLD_FIELD]
    return clone
  })
  if (released) saveRows('patrol', next)
  return released
}

// === 办理依据 / 追溯 ===

/** 一台设备的全部标样核查办理依据（按时间倒序） */
export function reviewTimelineForDevice(deviceCode: unknown): DeviceReview[] {
  return calibrationsForDevice(deviceCode)
    .filter((row) => row.status === '已确认')
    .map((row) => ({
      calibrationId: Number(row.id),
      calCode: String(row['标样编号'] ?? ''),
      result: String(row['核查结果'] ?? ''),
      abnormal: isAbnormalResult(row['核查结果']),
      reviewedAt: String(row['核查办理时间'] ?? ''),
      reviewer: String(row['负责人'] ?? ''),
    }))
    .reverse()
}

/** 凭报警反查实际核查与设备办理结果 */
export function traceByAlert(alertId: number): {
  alert: EntryRow | null
  calibration: EntryRow | null
  devices: EntryRow[]
} {
  const alert = listRows('alert').find((row) => Number(row.id) === alertId) ?? null
  const calId = alert ? Number(alert[ALERT_CAL_FIELD] ?? String(alert['附注'] ?? '').match(/标样核查#(\d+)触发/)?.[1] ?? NaN) : NaN
  const calibration = Number.isFinite(calId)
    ? listRows('calibration').find((row) => Number(row.id) === calId) ?? null
    : null
  const devices = calibration ? devicesForCalibration(calibration['标样编号']) : []
  return { alert, calibration, devices }
}

/** 凭设备编号查这台设备经历过的实际核查 */
export function traceByDeviceCode(deviceCode: string): { device: EntryRow | null; reviews: DeviceReview[] } {
  const device = listRows('device').find((row) => String(row['设备编号']) === deviceCode) ?? null
  return { device, reviews: reviewTimelineForDevice(deviceCode) }
}

// === 组合流程：确认一份标样核查 ===

export type CompleteCalibrationResult = {
  ok: boolean
  message: string
  alert: EntryRow | null
  alertCreated: boolean
  devices: EntryRow[]
  deviceUpdated: number
  reviewedAt: string
  abnormal: boolean
}

/**
 * 确认异常/合格核查的完整编排：
 * 幂等报警 → 结论回写台账 → 冻结/恢复设备待用资格 → 关联已接手巡检打冲突标记。
 * 重复确认同一条记录不会再产生第二份报警。
 */
export function completeCalibrationReview(calRow: EntryRow): CompleteCalibrationResult {
  const abnormal = isAbnormalResult(calRow['核查结果'])
  const { alert, created: alertCreated } = createAlertForCalibration(calRow)
  const { devices, updated, reviewedAt } = writeReviewToDevices(calRow)

  // 新核查结论与原交班安排冲突：已接手却未开始的巡检给出可办项提示
  const conflictPatrols: string[] = []
  if (abnormal) {
    for (const device of devices) {
      const pending = listRows('patrol').filter((row) =>
        isSameDevice(device['设备编号'], row[PATROL_DEVICE_FIELD]) &&
        String(row[PATROL_HOLD_FIELD] ?? '') === '',
      )
      for (const patrol of pending) {
        attachPatrolHold(
          Number(patrol.id),
          'continue',
          `核查 ${calRow['标样编号']} 结论「${calRow['核查结果']}」与交班安排冲突，可带说明继续或转同班次复核`,
        )
        conflictPatrols.push(String(patrol.id))
      }
    }
  }

  logRequest('calibration', '完成核查', Number(calRow.id))
  const notes: string[] = []
  if (alert) notes.push(alertCreated ? `核查异常，已生成报警 #${alert.id}` : `关联报警 #${alert.id} 已存在，未重复生成`)
  notes.push(
    updated > 0
      ? `关联设备 ${devices.map((device) => device['设备编号']).join('、')} 已回写核查结论`
      : '无关联设备',
  )
  if (conflictPatrols.length) notes.push(`巡检 ${conflictPatrols.join('、')} 已标记冲突待选择`)

  return {
    ok: true,
    message: notes.join('；'),
    alert,
    alertCreated,
    devices,
    deviceUpdated: updated,
    reviewedAt,
    abnormal,
  }
}
