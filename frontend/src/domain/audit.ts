import { listRows, saveRows } from '@/data/local-store'
import type { EntryRow } from '@/data/types'

export const MODULE = 'audit'
export const ENTITY = '数据审核'
export const NAME = '数据审核'
export const OPERATION_TERM = "提交审核"
export const FIELDS = ["审核编号", "审核结论", "审核日期", "登记编号", "负责人", "生效版本", "附注"]
export const REQUIRED_FIELDS = ["审核编号", "审核结论", "审核日期"]
export const STATUS_ORDER = ["草稿", "待确认", "已确认", "已撤回"]
export const ACTION_RULES: Record<string, string> = {"提交审核": "已确认", "提交确认": "待确认", "撤回记录": "已撤回"}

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

/** 获取审核关联的分析报告（消费者：audit→lab） */
export function getLabReportForAudit(auditRow: EntryRow): EntryRow | null {
  const note = String(auditRow['附注'] || '')
  const labRows = listRows('lab')
  for (const lab of labRows) {
    const sampleCode = String(lab['样本编号'] || '')
    if (note.includes(sampleCode) || note.includes('分析报告') && String(lab['登记编号']).includes(String(auditRow['审核编号'] ?? '').substring(5, 9) || '')) {
      return lab
    }
  }
  return labRows.length > 0 ? labRows[0] : null
}

/** 获取审核关联的监测月报（消费者：audit→monthly） */
export function getMonthlyReportForAudit(auditRow: EntryRow): EntryRow | null {
  const note = String(auditRow['附注'] || '')
  const monthlyRows = listRows('monthly')
  for (const m of monthlyRows) {
    const month = String(m['统计月份'] || '')
    const basin = String(m['流域名称'] || '')
    if (note.includes(month) || note.includes(basin) || note.includes('监测月报')) return m
  }
  return null
}

/** 获取审核关联的超标报警（消费者：audit→alert） */
export function getAlertsForAudit(auditRow: EntryRow): EntryRow[] {
  return listRows('alert').filter((r) =>
    String(r['附注'] || '').includes(`#${auditRow.id}`) || String(r['登记编号']).includes(String(auditRow['审核编号'] ?? '').substring(5, 9) || '')
  )
}

/** 审核不通过时撤回关联记录状态（写入者：audit→origin 模块反馈） */
export function rejectAuditAndRevert(auditRow: EntryRow): { revertedModules: string[]; revertCount: number } {
  const conclusion = String(auditRow['审核结论'] || '')
  if (!conclusion.includes('不通过') && !conclusion.includes('驳回')) {
    return { revertedModules: [], revertCount: 0 }
  }
  const reverted: string[] = []
  const note = String(auditRow['附注'] || '')

  if (note.includes('分析报告') || note.includes('LAB')) {
    const labRows = listRows('lab').filter((r) => String(r['登记编号']).includes(note.substring(0, 8) || ''))
    for (const lab of labRows) {
      const idx = listRows('lab').findIndex((r) => r.id === lab.id)
      if (idx >= 0) {
        const updated = { ...listRows('lab')[idx], status: '已撤回', pending: false, abnormal: true }
        const all = listRows('lab').map((r, i) => i === idx ? updated : r)
        saveRows('lab', all)
        reverted.push('lab')
      }
    }
  }

  if (note.includes('监测月报')) {
    const monthlyRows = listRows('monthly').filter((r) => String(r['登记编号']).includes(note.substring(0, 8) || ''))
    for (const m of monthlyRows) {
      const idx = listRows('monthly').findIndex((r) => r.id === m.id)
      if (idx >= 0) {
        const updated = { ...listRows('monthly')[idx], status: '已撤回', pending: false, abnormal: true }
        const all = listRows('monthly').map((r, i) => i === idx ? updated : r)
        saveRows('monthly', all)
        reverted.push('monthly')
      }
    }
  }

  return { revertedModules: reverted, revertCount: reverted.length }
}

/** 审核通过率统计（转换者：audit→按结论聚合） */
export function auditPassRate(): { total: number; passed: number; rejected: number; rate: number } {
  const recs = listRows('audit').filter((r) => r.status === '已确认')
  const passed = recs.filter((r) => {
    const conclusion = String(r['审核结论'] || '')
    return conclusion.includes('通过') || conclusion.includes('合格')
  }).length
  const rejected = recs.length - passed
  return { total: recs.length, passed, rejected, rate: recs.length > 0 ? passed / recs.length : 0 }
}