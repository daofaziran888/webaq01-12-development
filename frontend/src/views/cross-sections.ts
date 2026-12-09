/**
 * 跨模块关联面板的按需加载器。
 * 列表页挂载时不会拉入这些只在「查看设备复核 / 关联数据」时才用得到的领域模块，
 * 全部通过动态 import 在展开面板的时点才请求对应页面资源。
 */
import { allRows } from '@/data/local-store'
import type { EntryRow } from '@/data/types'

export type CrossSection = {
  moduleKey: string
  label: string
  columns: string[]
  rows: EntryRow[]
}

export async function loadCrossSections(moduleKey: string, rows: EntryRow[]): Promise<CrossSection[]> {
  const data = allRows()
  const sections: CrossSection[] = []

  if (moduleKey === 'station') {
    const station = await import('@/domain/station')
    const confirmedStation = rows.find((r) => r.status === '已确认')
    if (!confirmedStation) return sections
    const code = String(confirmedStation['站点编号'] || '')
    sections.push(
      {
        moduleKey: 'water',
        label: '关联水质记录',
        columns: ['采样点位', '溶解氧值', '浊度读数', 'status'],
        rows: station.getWaterRecordsForStation(code),
      },
      {
        moduleKey: 'air',
        label: '关联气体分析',
        columns: ['监测点位', '二氧化硫', '氮氧化物', 'status'],
        rows: station.getAirRecordsForStation(code),
      },
      {
        moduleKey: 'noise',
        label: '关联噪声监测',
        columns: ['监测点位', '分贝读数', '监测时段', 'status'],
        rows: station.getNoiseRecordsForStation(code),
      },
      {
        moduleKey: 'patrol',
        label: '关联巡查路径',
        columns: ['起点编号', '终点编号', '路径长度', 'status'],
        rows: station.getPatrolPathsForStation(code),
      },
      {
        moduleKey: 'device',
        label: '关联监测设备',
        columns: ['设备编号', '校准日期', '下次维护', '使用资格', 'status'],
        rows: station.getDevicesForStation(code),
      },
    )
    const summary = station.getAlertSummaryForStation(code)
    if (summary.total > 0) {
      sections.push({ moduleKey: 'alert', label: `超标报警汇总 (共${summary.total}条)`, columns: [], rows: [] })
    }
    return sections
  }

  if (moduleKey === 'patrol') {
    const confirmedPatrol = rows.find((r) => r.status === '已确认')
    if (!confirmedPatrol) return sections
    const start = String(confirmedPatrol['起点编号'] || '')
    const end = String(confirmedPatrol['终点编号'] || '')
    sections.push({
      moduleKey: 'water',
      label: '路径覆盖水质记录',
      columns: ['采样点位', '溶解氧值', '浊度读数', 'status'],
      rows: (data['water'] || []).filter((r) => {
        const point = String(r['采样点位'] || '')
        return point.includes(start) || point.includes(end)
      }),
    })
    return sections
  }

  if (moduleKey === 'flow') {
    const flow = await import('@/domain/flow')
    const confirmedFlow = rows.find((r) => r.status === '已确认')
    if (!confirmedFlow) return sections
    const sectionCode = String(confirmedFlow['断面编号'] || '')
    flow.sectionMonitoringSnapshot(sectionCode)
    sections.push({
      moduleKey: 'summary',
      label: `断面 ${sectionCode} 综合监测`,
      columns: [],
      rows: [],
    })
    return sections
  }

  if (moduleKey === 'transfer') {
    const transfer = await import('@/domain/transfer')
    const confirmedTransfer = rows.find((r) => r.status === '已确认')
    if (!confirmedTransfer) return sections
    const sampleCode = String(confirmedTransfer['样品编号'] || '')
    const trace = transfer.buildSampleTrace(sampleCode)
    sections.push({
      moduleKey: 'trace',
      label: `样品 ${sampleCode} 追溯链路 (${trace.totalTransferSteps}步流转)`,
      columns: [],
      rows: [],
    })
    return sections
  }

  if (moduleKey === 'handover') {
    const handover = await import('@/domain/handover')
    const current = rows[rows.length - 1]
    if (!current) return sections
    const person = String(current['交班人员'] || '')
    const summary = handover.handoverSummaryForPerson(person)
    sections.push({
      moduleKey: 'summary',
      label: `交班汇总：待处理 ${summary.totalPendingItems} 项`,
      columns: [],
      rows: [],
    })
    return sections
  }

  // 设备页的复核面板：回写后的办理依据与可追溯的实际核查
  if (moduleKey === 'device') {
    const device = await import('@/domain/device')
    const target = rows.find((r) => r.status === '已确认') ?? rows[0]
    if (!target) return sections
    const code = String(target['设备编号'] || '')
    sections.push({
      moduleKey: 'calibration',
      label: `设备 ${code} 的标样复核办理依据`,
      columns: ['标样编号', '核查结果', '核查办理时间', '负责人', 'status'],
      rows: device.getCalibrationsForDevice(code),
    })
    return sections
  }

  return sections
}
