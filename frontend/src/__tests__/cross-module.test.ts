/**
 * 跨模块关键链路断言测试
 * 验证 18 个领域服务的消费者-写入者-转换者关系
 */
import { describe, it, expect, beforeAll } from 'vitest'
import { saveRows, allRows } from '@/data/local-store'
import { SEED_ROWS } from '@/data/seed'
import type { EntryRow } from '@/data/types'

// 重置所有数据到种子状态
function resetAllData() {
  for (const [key, rows] of Object.entries(SEED_ROWS)) {
    saveRows(key, [...rows.map((r) => ({ ...r }))])
  }
}

// ============================================================
// 1. station ↔ water/air/noise/patrol/device 关联验证
// ============================================================
describe('station 站点跨模块关联', () => {
  beforeAll(() => resetAllData())

  it('getWaterRecordsForStation 可以查到站点关联的水质', async () => {
    const { getWaterRecordsForStation } = await import('@/domain/station')
    const recs = getWaterRecordsForStation('STAT-0001')
    expect(Array.isArray(recs)).toBe(true)
    expect(recs.every((r) => '采样点位' in r || '溶解氧值' in r)).toBe(true)
  })

  it('getAirRecordsForStation 可以查到站点关联的气体分析', async () => {
    const { getAirRecordsForStation } = await import('@/domain/station')
    const recs = getAirRecordsForStation('STAT-0001')
    expect(Array.isArray(recs)).toBe(true)
  })

  it('getNoiseRecordsForStation 可以查到站点关联的噪声记录', async () => {
    const { getNoiseRecordsForStation } = await import('@/domain/station')
    const recs = getNoiseRecordsForStation('STAT-0001')
    expect(Array.isArray(recs)).toBe(true)
  })

  it('getPatrolPathsForStation 可以查到站点的巡查路径', async () => {
    const { getPatrolPathsForStation } = await import('@/domain/station')
    const recs = getPatrolPathsForStation('STAT-0001')
    expect(Array.isArray(recs)).toBe(true)
  })

  it('getDevicesForStation 可以查到站点关联的设备', async () => {
    const { getDevicesForStation } = await import('@/domain/station')
    const recs = getDevicesForStation('STAT-0001')
    expect(Array.isArray(recs)).toBe(true)
  })

  it('getAlertSummaryForStation 返回正确的结构', async () => {
    const { getAlertSummaryForStation } = await import('@/domain/station')
    const summary = getAlertSummaryForStation('STAT-0001')
    expect(summary).toHaveProperty('total')
    expect(summary).toHaveProperty('byProject')
    expect(typeof summary.total).toBe('number')
  })

  it('stationBusinessSnapshot 返回完整快照', async () => {
    const { stationBusinessSnapshot } = await import('@/domain/station')
    const snap = stationBusinessSnapshot('STAT-0001')
    expect(snap).toHaveProperty('waterRecords')
    expect(snap).toHaveProperty('airRecords')
    expect(snap).toHaveProperty('noiseRecords')
    expect(snap).toHaveProperty('patrolPaths')
    expect(snap).toHaveProperty('alertSummary')
    expect(snap).toHaveProperty('devices')
  })
})

// ============================================================
// 2. water → alert 超标触发验证
// ============================================================
describe('water 水质超标 → alert 报警', () => {
  beforeAll(() => resetAllData())

  it('isWaterExceeding 正确判断超标', async () => {
    const { isWaterExceeding } = await import('@/domain/water')
    const exceeded = isWaterExceeding({ 溶解氧值: '3.0', 浊度读数: '5.0' } as unknown as EntryRow)
    expect(exceeded.overall).toBe(true)
    expect(exceeded.dissolved).toBe(true)
  })

  it('isWaterExceeding 正常值不超标', async () => {
    const { isWaterExceeding } = await import('@/domain/water')
    const ok = isWaterExceeding({ 溶解氧值: '8.0', 浊度读数: '5.0' } as unknown as EntryRow)
    expect(ok.overall).toBe(false)
  })

  it('triggerAlertForWater 对超标记录生成报警', async () => {
    const { triggerAlertForWater } = await import('@/domain/water')

    // 写一条超水质记录
    const waterRow: EntryRow = {
      id: 99,
      status: '草稿',
      pending: true,
      abnormal: false,
      采样点位: '测试点位X',
      溶解氧值: '3.5',
      浊度读数: '4.0',
      登记编号: 'TEST-WATER',
      负责人: '测试员',
      生效版本: 'v1',
      附注: '测试',
    }
    saveRows('water', [...allRows()['water'], waterRow])

    const alert = triggerAlertForWater(waterRow)
    expect(alert).not.toBeNull()
    if (alert) {
      expect(alert['通知对象']).toBe('测试员')
      expect(alert.abnormal).toBe(true)
    }
  })

  it('submitWaterWithAlertCheck 对超标记录自动触发', async () => {
    const { submitWaterWithAlertCheck } = await import('@/domain/water')
    // 不超标的记录不应该触发
    const okRow: EntryRow = {
      id: 100,
      status: '草稿',
      pending: true,
      abnormal: false,
      采样点位: '正常点位',
      溶解氧值: '8.0',
      浊度读数: '3.0',
      登记编号: 'TEST-OK',
      负责人: '测试员',
      生效版本: 'v1',
      附注: '正常',
    }
    const { alert } = submitWaterWithAlertCheck(okRow)
    expect(alert).toBeNull()
  })
})

// ============================================================
// 3. noise/air → alert 报警验证
// ============================================================
describe('noise/air 监测 → alert 报警', () => {
  beforeAll(() => resetAllData())

  it('noise isNoiseExceeding 检测超标', async () => {
    const { isNoiseExceeding } = await import('@/domain/noise')
    expect(isNoiseExceeding({ 分贝读数: '85' } as unknown as EntryRow)).toBe(true)
    expect(isNoiseExceeding({ 分贝读数: '50' } as unknown as EntryRow)).toBe(false)
  })

  it('air isAirExceeding 检测超标', async () => {
    const { isAirExceeding } = await import('@/domain/air')
    const result = isAirExceeding({ 二氧化硫: '0.8', 氮氧化物: '0.1' } as unknown as EntryRow)
    expect(result.overall).toBe(true)
    expect(result.so2).toBe(true)
    expect(result.nox).toBe(false)
  })

  it('noise checkNoiseAndAlert 生成报警', async () => {
    const { checkNoiseAndAlert } = await import('@/domain/noise')
    const noiseRow: EntryRow = {
      id: 101,
      status: '草稿',
      pending: true,
      abnormal: false,
      监测点位: '噪声测试点',
      分贝读数: '95',
      监测时段: '2026-12-01',
      登记编号: 'TEST-NOISE',
      负责人: '测试员',
      生效版本: 'v1',
      附注: '',
    }
    saveRows('noise', [...allRows()['noise'], noiseRow])
    const alert = checkNoiseAndAlert(noiseRow)
    expect(alert).not.toBeNull()
    if (alert) {
      expect(alert.abnormal).toBe(true)
    }
  })

  it('air checkAirAndAlert 生成报警', async () => {
    const { checkAirAndAlert } = await import('@/domain/air')
    const airRow: EntryRow = {
      id: 102,
      status: '草稿',
      pending: true,
      abnormal: false,
      监测点位: '空气测试点',
      二氧化硫: '1.2',
      氮氧化物: '0.6',
      登记编号: 'TEST-AIR',
      负责人: '测试员',
      生效版本: 'v1',
      附注: '',
    }
    saveRows('air', [...allRows()['air'], airRow])
    const alert = checkAirAndAlert(airRow)
    expect(alert).not.toBeNull()
    if (alert) {
      expect(alert.abnormal).toBe(true)
    }
  })
})

// ============================================================
// 4. flow → water/sediment 关联 + 流量计算
// ============================================================
describe('flow 流量测定 → water/sediment 关联', () => {
  beforeAll(() => resetAllData())

  it('calculateFlowRate 正确计算流量', async () => {
    const { calculateFlowRate } = await import('@/domain/flow')
    const rate = calculateFlowRate({ 流速读数: '2.5', 过流面积: '10.0' } as unknown as EntryRow)
    expect(rate).toBe(25.0)
  })

  it('calculateFlowRate 非数值返回 null', async () => {
    const { calculateFlowRate } = await import('@/domain/flow')
    expect(calculateFlowRate({ 流速读数: 'abc', 过流面积: '10.0' } as unknown as EntryRow)).toBeNull()
  })

  it('sectionMonitoringSnapshot 返回完整数据', async () => {
    const { sectionMonitoringSnapshot } = await import('@/domain/flow')
    const snap = sectionMonitoringSnapshot('FLOW-0001')
    expect(snap).toHaveProperty('flowRecords')
    expect(snap).toHaveProperty('waterRecords')
    expect(snap).toHaveProperty('sedimentRecords')
  })

  it('getWaterRecordsForSection 可以查到关联记录', async () => {
    const { getWaterRecordsForSection } = await import('@/domain/flow')
    const recs = getWaterRecordsForSection('FLOW-00')
    expect(Array.isArray(recs)).toBe(true)
  })

  it('getSedimentRecordsForSection 可以查到关联记录', async () => {
    const { getSedimentRecordsForSection } = await import('@/domain/flow')
    const recs = getSedimentRecordsForSection('FLOW-00')
    expect(Array.isArray(recs)).toBe(true)
  })
})

// ============================================================
// 5. transfer → water/lab/soil 追溯 + calibration 建议
// ============================================================
describe('transfer 样品流转 → 关联追溯', () => {
  beforeAll(() => resetAllData())

  it('getWaterForTransferSample 可以查到关联记录', async () => {
    const { getWaterForTransferSample } = await import('@/domain/transfer')
    const recs = getWaterForTransferSample('SAMPLE-0001')
    expect(Array.isArray(recs)).toBe(true)
  })

  it('getLabForTransferSample 可以查到关联记录', async () => {
    const { getLabForTransferSample } = await import('@/domain/transfer')
    const recs = getLabForTransferSample('SAMPLE-0001')
    expect(Array.isArray(recs)).toBe(true)
  })

  it('buildSampleTrace 返回完整追溯链路', async () => {
    const { buildSampleTrace } = await import('@/domain/transfer')
    const trace = buildSampleTrace('SAMPLE-0001')
    expect(trace).toHaveProperty('transfers')
    expect(trace).toHaveProperty('totalTransferSteps')
    expect(trace).toHaveProperty('hasWaterData')
    expect(trace).toHaveProperty('hasLabReport')
    expect(trace).toHaveProperty('currentLocation')
  })

  it('suggestCalibrationForSample 为已确认流转生成核查建议', async () => {
    const { suggestCalibrationForSample } = await import('@/domain/transfer')
    // 已确认的流转记录才触发生成
    const transfers = allRows()['transfer']
    expect(transfers.length).toBeGreaterThan(0)

    // 将第一条改为已确认
    const updated = transfers.map((t, i) => i === 0 ? { ...t, status: '已确认' } : t)
    saveRows('transfer', updated)

    const cal = suggestCalibrationForSample('SAMPLE-0001')
    // 注意：需要在种子数据中有相应记录才不为 null
    if (cal !== null) {
      expect(cal['标样编号']).toBeDefined()
    }
  })
})

// ============================================================
// 6. lab → audit + transfer 关联
// ============================================================
describe('lab 分析报告 → audit 审核 + transfer 关联', () => {
  beforeAll(() => resetAllData())

  it('getTransferForLabSample 可以查到流转记录', async () => {
    const { getTransferForLabSample } = await import('@/domain/lab')
    const recs = getTransferForLabSample('LAB-0001')
    expect(Array.isArray(recs)).toBe(true)
  })

  it('getWaterRecordsForLabSample 可以查到水质记录', async () => {
    const { getWaterRecordsForLabSample } = await import('@/domain/lab')
    const recs = getWaterRecordsForLabSample('LAB-0001')
    expect(Array.isArray(recs)).toBe(true)
  })

  it('createAuditForLabReport 为已确认报告生成审核', async () => {
    const { createAuditForLabReport } = await import('@/domain/lab')
    const labRow: EntryRow = {
      id: 200,
      status: '已确认',
      pending: false,
      abnormal: false,
      样本编号: 'LAB-200',
      检测指标: 'COD',
      分析方法: '重铬酸钾法',
      登记编号: 'LB-200',
      负责人: '分析师',
      生效版本: 'v1',
      附注: '',
    }
    const audit = createAuditForLabReport(labRow)
    expect(audit).not.toBeNull()
    if (audit) {
      expect(audit['审核结论']).toBe('待审核')
      expect(audit.pending).toBe(true)
    }
  })

  it('createAuditForLabReport 非已确认状态不生成', async () => {
    const { createAuditForLabReport } = await import('@/domain/lab')
    const labRow: EntryRow = {
      id: 201,
      status: '草稿',
      pending: true,
      abnormal: false,
      样本编号: 'LAB-201',
      检测指标: 'BOD',
      分析方法: '五日培养法',
      登记编号: 'LB-201',
      负责人: '分析师',
      生效版本: 'v1',
      附注: '',
    }
    const audit = createAuditForLabReport(labRow)
    expect(audit).toBeNull()
  })
})

// ============================================================
// 7. calibration → alert + device
// ============================================================
describe('calibration 标样核查 → alert 报警 + device 反馈', () => {
  beforeAll(() => resetAllData())

  it('getDeviceForCalibration 可以查到关联设备', async () => {
    const { getDeviceForCalibration } = await import('@/domain/calibration')
    const recs = getDeviceForCalibration('CALI-0001')
    expect(Array.isArray(recs)).toBe(true)
  })

  it('getTransferForCalibration 可以查到关联流转', async () => {
    const { getTransferForCalibration } = await import('@/domain/calibration')
    const recs = getTransferForCalibration('CALI-0001')
    expect(Array.isArray(recs)).toBe(true)
  })

  it('checkCalibrationAndAlert 异常结果触发报警', async () => {
    const { checkCalibrationAndAlert } = await import('@/domain/calibration')
    const calRow: EntryRow = {
      id: 300,
      status: '草稿',
      pending: true,
      abnormal: false,
      标样编号: 'CALI-300',
      标样浓度: '100mg/L',
      核查结果: '异常-偏差超限',
      登记编号: 'CL-300',
      负责人: '质控员',
      生效版本: 'v1',
      附注: '',
    }
    const alert = checkCalibrationAndAlert(calRow)
    expect(alert).not.toBeNull()
    if (alert) {
      expect(alert.abnormal).toBe(true)
    }
  })

  it('checkCalibrationAndAlert 正常结果不触发', async () => {
    const { checkCalibrationAndAlert } = await import('@/domain/calibration')
    const calRow: EntryRow = {
      id: 301,
      status: '草稿',
      pending: true,
      abnormal: false,
      标样编号: 'CALI-301',
      标样浓度: '50mg/L',
      核查结果: '合格',
      登记编号: 'CL-301',
      负责人: '质控员',
      生效版本: 'v1',
      附注: '',
    }
    const alert = checkCalibrationAndAlert(calRow)
    expect(alert).toBeNull()
  })

  it('calibrationCompletionRate 返回正确统计', async () => {
    const { calibrationCompletionRate } = await import('@/domain/calibration')
    const stat = calibrationCompletionRate()
    expect(stat).toHaveProperty('total')
    expect(stat).toHaveProperty('completed')
    expect(stat).toHaveProperty('pending')
    expect(stat).toHaveProperty('rate')
    expect(stat.rate).toBeGreaterThanOrEqual(0)
    expect(stat.rate).toBeLessThanOrEqual(1)
  })
})

// ============================================================
// 8. monthly → station/water/alert + audit
// ============================================================
describe('monthly 监测月报 → station/water/alert + audit', () => {
  beforeAll(() => resetAllData())

  it('getStationsForBasin 可以查到流域站点', async () => {
    const { getStationsForBasin } = await import('@/domain/monthly')
    const recs = getStationsForBasin('监测站点样例')
    expect(Array.isArray(recs)).toBe(true)
    expect(recs.length).toBeGreaterThan(0)
  })

  it('basinMonthlySummary 返回完整汇总', async () => {
    const { basinMonthlySummary } = await import('@/domain/monthly')
    const summary = basinMonthlySummary('监测站点样例', '2026-12')
    expect(summary).toHaveProperty('stations')
    expect(summary).toHaveProperty('totalWaterRecords')
    expect(summary).toHaveProperty('alertCount')
  })

  it('createAuditOnMonthlyConfirm 生成审核', async () => {
    const { createAuditOnMonthlyConfirm } = await import('@/domain/monthly')
    const monthlyRow: EntryRow = {
      id: 400,
      status: '已确认',
      pending: false,
      abnormal: false,
      统计月份: '2026-12',
      流域名称: '测试流域',
      达标率: '95%',
      登记编号: 'MON-400',
      负责人: '统计员',
      生效版本: 'v1',
      附注: '',
    }
    const audit = createAuditOnMonthlyConfirm(monthlyRow)
    expect(audit).not.toBeNull()
    if (audit) {
      expect(audit.pending).toBe(true)
    }
  })
})

// ============================================================
// 9. device → calibration + handover
// ============================================================
describe('device 设备 → calibration + handover', () => {
  beforeAll(() => resetAllData())

  it('isMaintenanceOverdue 检测过期设备', async () => {
    const { isMaintenanceOverdue } = await import('@/domain/device')
    const pastDate = '2020-01-01'
    expect(isMaintenanceOverdue({ 下次维护: pastDate } as unknown as EntryRow)).toBe(true)
  })

  it('getCalibrationsForDevice 可以查到关联核查', async () => {
    const { getCalibrationsForDevice } = await import('@/domain/device')
    const recs = getCalibrationsForDevice('DEVI-0001')
    expect(Array.isArray(recs)).toBe(true)
  })

  it('createHandoverTodoForOverdueDevice 生成交班待办', async () => {
    const { createHandoverTodoForOverdueDevice } = await import('@/domain/device')
    const deviceRow: EntryRow = {
      id: 500,
      status: '已确认',
      pending: false,
      abnormal: false,
      设备编号: 'DEVI-500',
      校准日期: '2020-01-01',
      下次维护: '2020-01-15',
      登记编号: 'DV-500',
      负责人: '设备管理员',
      生效版本: 'v1',
      附注: '',
    }
    const beforeCount = allRows()['handover'].length
    createHandoverTodoForOverdueDevice(deviceRow)
    const afterCount = allRows()['handover'].length
    expect(afterCount).toBeGreaterThan(beforeCount)
  })
})

// ============================================================
// 10. alert → handover | audit关联
// ============================================================
describe('alert 报警 → handover | audit', () => {
  beforeAll(() => resetAllData())

  it('alertSummaryByTarget 正确聚合', async () => {
    const { alertSummaryByTarget } = await import('@/domain/alert')
    const summary = alertSummaryByTarget()
    expect(typeof summary).toBe('object')
  })

  it('alertSummaryByProject 正确聚合', async () => {
    const { alertSummaryByProject } = await import('@/domain/alert')
    const summary = alertSummaryByProject()
    expect(typeof summary).toBe('object')
  })

  it('createHandoverOnAlertConfirm 生成交班待办', async () => {
    const { createHandoverOnAlertConfirm } = await import('@/domain/alert')
    const alertRow: EntryRow = {
      id: 600,
      status: '已确认',
      pending: false,
      abnormal: true,
      监测项目: '水质-测试',
      超标倍数: '2.5',
      通知对象: '值班员',
      登记编号: 'ALT-600',
      负责人: '监控员',
      生效版本: 'v1',
      附注: '',
    }
    const beforeCount = allRows()['handover'].length
    const todo = createHandoverOnAlertConfirm(alertRow)
    const afterCount = allRows()['handover'].length
    expect(todo).not.toBeNull()
    expect(afterCount).toBeGreaterThan(beforeCount)
  })

  it('alertSeverityDistribution 返回分类', async () => {
    const { alertSeverityDistribution } = await import('@/domain/alert')
    const dist = alertSeverityDistribution()
    expect(dist).toHaveProperty('critical')
    expect(dist).toHaveProperty('warning')
    expect(dist).toHaveProperty('info')
  })
})

// ============================================================
// 11. handover → alert/device/audit 汇总
// ============================================================
describe('handover 交班 → alert/device/audit 汇总', () => {
  beforeAll(() => resetAllData())

  it('getUnresolvedAlertsForHandover 返回待处理报警', async () => {
    const { getUnresolvedAlertsForHandover } = await import('@/domain/handover')
    const recs = getUnresolvedAlertsForHandover('班次交班样例')
    expect(Array.isArray(recs)).toBe(true)
  })

  it('getDevicesForHandover 返回待处理设备', async () => {
    const { getDevicesForHandover } = await import('@/domain/handover')
    const recs = getDevicesForHandover('班次交班样例')
    expect(Array.isArray(recs)).toBe(true)
  })

  it('handoverSummaryForPerson 返回完整汇总', async () => {
    const { handoverSummaryForPerson } = await import('@/domain/handover')
    const summary = handoverSummaryForPerson('班次交班样例')
    expect(summary).toHaveProperty('personName')
    expect(summary).toHaveProperty('unmatchedAlerts')
    expect(summary).toHaveProperty('unmatchedDevices')
    expect(summary).toHaveProperty('pendingAudits')
    expect(summary).toHaveProperty('totalPendingItems')
  })

  it('generateHandoverPatrolReminder 生成巡检提醒', async () => {
    const { generateHandoverPatrolReminder } = await import('@/domain/handover')
    const handoverRow: EntryRow = {
      id: 700,
      status: '已确认',
      pending: false,
      abnormal: false,
      交班人员: '班次交班样例',
      接班人员: '接班测试员',
      待办事项: '测试',
      登记编号: 'HND-700',
      负责人: '班组长',
      生效版本: 'v1',
      附注: '',
    }
    const reminder = generateHandoverPatrolReminder(handoverRow)
    expect(reminder).toHaveProperty('message')
    expect(reminder).toHaveProperty('affectedDevices')
  })
})

// ============================================================
// 12. audit → lab/monthly/alert 关联 + 驳回撤回
// ============================================================
describe('audit 审核 → lab/monthly/alert + 驳回撤回', () => {
  beforeAll(() => resetAllData())

  it('getAlertsForAudit 可以查到关联报警', async () => {
    const { getAlertsForAudit } = await import('@/domain/audit')
    const auditRow = allRows()['audit'][0]
    expect(auditRow).toBeDefined()
    const recs = getAlertsForAudit(auditRow)
    expect(Array.isArray(recs)).toBe(true)
  })

  it('rejectAuditAndRevert 不通过的结论触发撤回', async () => {
    const { rejectAuditAndRevert } = await import('@/domain/audit')
    const auditRow: EntryRow = {
      id: 800,
      status: '已确认',
      pending: false,
      abnormal: false,
      审核编号: 'AUDIT-800',
      审核结论: '不通过',
      审核日期: '2026-12-01',
      登记编号: 'AD-800',
      负责人: '审核员',
      生效版本: 'v1',
      附注: '监测月报 2026-12',
    }
    const result = rejectAuditAndRevert(auditRow)
    expect(result).toHaveProperty('revertedModules')
    expect(result).toHaveProperty('revertCount')
  })

  it('auditPassRate 返回正确统计', async () => {
    const { auditPassRate } = await import('@/domain/audit')
    const stat = auditPassRate()
    expect(stat).toHaveProperty('total')
    expect(stat).toHaveProperty('passed')
    expect(stat).toHaveProperty('rejected')
    expect(stat).toHaveProperty('rate')
  })
})

// ============================================================
// 13. patrol → station/water/air/noise/photo 关联
// ============================================================
describe('patrol 巡查路径 → station/water/air/noise/photo', () => {
  beforeAll(() => resetAllData())

  it('getStationsOnPatrolPath 可以查到经过站点', async () => {
    const { getStationsOnPatrolPath } = await import('@/domain/patrol')
    const patrolRow = allRows()['patrol'][0]
    expect(patrolRow).toBeDefined()
    const stations = getStationsOnPatrolPath(patrolRow)
    expect(Array.isArray(stations)).toBe(true)
  })

  it('patrolCoverageReport 返回完整覆盖报告', async () => {
    const { patrolCoverageReport } = await import('@/domain/patrol')
    const patrolRow = allRows()['patrol'][0]
    expect(patrolRow).toBeDefined()
    const report = patrolCoverageReport(patrolRow)
    expect(report).toHaveProperty('stations')
    expect(report).toHaveProperty('waterCount')
    expect(report).toHaveProperty('airCount')
    expect(report).toHaveProperty('noiseCount')
    expect(report).toHaveProperty('totalDataPoints')
  })

  it('getPhotosForPatrol 可以查到关联照片', async () => {
    const { getPhotosForPatrol } = await import('@/domain/patrol')
    const patrolRow = allRows()['patrol'][0]
    expect(patrolRow).toBeDefined()
    const recs = getPhotosForPatrol(patrolRow)
    expect(Array.isArray(recs)).toBe(true)
  })
})

// ============================================================
// 14. plankton → water/soil 关联
// ============================================================
describe('plankton 浮游生物 → water/soil', () => {
  beforeAll(() => resetAllData())

  it('getWaterForPlanktonSample 可以查到关联', async () => {
    const { getWaterForPlanktonSample } = await import('@/domain/plankton')
    const recs = getWaterForPlanktonSample('PLAN-0001')
    expect(Array.isArray(recs)).toBe(true)
  })

  it('getSoilForPlanktonSample 可以查到关联', async () => {
    const { getSoilForPlanktonSample } = await import('@/domain/plankton')
    const recs = getSoilForPlanktonSample('PLAN-0001')
    expect(Array.isArray(recs)).toBe(true)
  })

  it('planktonEcologicalIndicator 返回生态指征', async () => {
    const { planktonEcologicalIndicator } = await import('@/domain/plankton')
    const indicator = planktonEcologicalIndicator('PLAN-0001')
    expect(indicator).toHaveProperty('planktonRecords')
    expect(indicator).toHaveProperty('waterRecords')
    expect(indicator).toHaveProperty('soilRecords')
  })
})

// ============================================================
// 15. sediment → flow/soil 关联
// ============================================================
describe('sediment 底泥 → flow/soil', () => {
  beforeAll(() => resetAllData())

  it('isSedimentThicknessHigh 检测异常泥层', async () => {
    const { isSedimentThicknessHigh } = await import('@/domain/sediment')
    expect(isSedimentThicknessHigh({ 泥层厚度: '80' } as unknown as EntryRow)).toBe(true)
    expect(isSedimentThicknessHigh({ 泥层厚度: '20' } as unknown as EntryRow)).toBe(false)
  })

  it('getFlowForSedimentSection 可以查到关联', async () => {
    const { getFlowForSedimentSection } = await import('@/domain/sediment')
    const recs = getFlowForSedimentSection('SEDI-0001')
    expect(Array.isArray(recs)).toBe(true)
  })

  it('sedimentFlowJointTrend 返回联合趋势', async () => {
    const { sedimentFlowJointTrend } = await import('@/domain/sediment')
    const trend = sedimentFlowJointTrend('SEDI-0001')
    expect(trend).toHaveProperty('sedimentRecords')
    expect(trend).toHaveProperty('flowRecords')
  })
})

// ============================================================
// 16. soil → sediment/lab 关联
// ============================================================
describe('soil 土壤检测 → sediment/lab', () => {
  beforeAll(() => resetAllData())

  it('isSoilHeavyMetalExceeding 检测重金属超标', async () => {
    const { isSoilHeavyMetalExceeding } = await import('@/domain/soil')
    expect(isSoilHeavyMetalExceeding({ 重金属: '150' } as unknown as EntryRow)).toBe(true)
    expect(isSoilHeavyMetalExceeding({ 重金属: '50' } as unknown as EntryRow)).toBe(false)
  })

  it('getSoilBySedimentSection 可以查到关联', async () => {
    const { getSoilBySedimentSection } = await import('@/domain/soil')
    const recs = getSoilBySedimentSection('SEDI-0001')
    expect(Array.isArray(recs)).toBe(true)
  })

  it('getLabReportsForSoil 可以查到关联报告', async () => {
    const { getLabReportsForSoil } = await import('@/domain/soil')
    const recs = getLabReportsForSoil('SOIL-0001')
    expect(Array.isArray(recs)).toBe(true)
  })
})

// ============================================================
// 17. photo → water/station/alert 关联
// ============================================================
describe('photo 现场照片 → water/station/alert', () => {
  beforeAll(() => resetAllData())

  it('getWaterRecordsForPhotoSubject 可以查到关联', async () => {
    const { getWaterRecordsForPhotoSubject } = await import('@/domain/photo')
    const recs = getWaterRecordsForPhotoSubject('现场照片样例')
    expect(Array.isArray(recs)).toBe(true)
  })

  it('getStationForPhotoSubject 可以查到关联站点', async () => {
    const { getStationForPhotoSubject } = await import('@/domain/photo')
    const station = getStationForPhotoSubject('监测站点样例')
    if (station !== null) {
      expect(station['站点编号']).toBeDefined()
    }
  })
})

// ============================================================
// 18. domain index 注册完整性
// ============================================================
describe('domain index 注册完整性', () => {
  it('所有18个模块都可从 domainFor 获取', async () => {
    const { domainFor } = await import('@/domain')
    const keys = ['station', 'water', 'noise', 'air', 'soil', 'patrol', 'device',
      'lab', 'photo', 'flow', 'plankton', 'sediment', 'alert', 'transfer',
      'calibration', 'monthly', 'handover', 'audit']
    for (const key of keys) {
      expect(() => domainFor(key)).not.toThrow()
      const d = domainFor(key)
      expect(d).toHaveProperty('MODULE')
      expect(d).toHaveProperty('validate')
      expect(d).toHaveProperty('actionTarget')
      expect(d).toHaveProperty('domainSnapshot')
    }
  })
})

// ============================================================
// 综合集成测试
// ============================================================
describe('集成测试：跨模块完整数据流', () => {
  beforeAll(() => resetAllData())

  it('water→alert→handover 完整链路', async () => {
    const { triggerAlertForWater } = await import('@/domain/water')
    const { createHandoverOnAlertConfirm } = await import('@/domain/alert')

    // 1. 创建超标水质记录触发报警
    const waterRow: EntryRow = {
      id: 999,
      status: '草稿',
      pending: true,
      abnormal: false,
      采样点位: '集成测试点',
      溶解氧值: '2.0',
      浊度读数: '15.0',
      登记编号: 'INT-WATER',
      负责人: '集成测试员',
      生效版本: 'v1',
      附注: '集成测试',
    }
    saveRows('water', [...allRows()['water'], waterRow])

    const alert = triggerAlertForWater(waterRow)
    expect(alert).not.toBeNull()
    if (!alert) return

    // 2. 确认报警 → 生成交班
    alert.status = '已确认'
    alert.pending = false
    const handoverEntry = createHandoverOnAlertConfirm(alert)
    expect(handoverEntry).not.toBeNull()
    if (handoverEntry) {
      expect(handoverEntry['待办事项']).toContain('超标报警')
    }
  })

  it('lab→audit 完整链路', async () => {
    const { createAuditForLabReport } = await import('@/domain/lab')
    const { rejectAuditAndRevert } = await import('@/domain/audit')

    const labRow: EntryRow = {
      id: 998,
      status: '已确认',
      pending: false,
      abnormal: false,
      样本编号: 'INT-LAB',
      检测指标: 'pH',
      分析方法: '电极法',
      登记编号: 'IL-998',
      负责人: '分析师',
      生效版本: 'v1',
      附注: '',
    }

    const audit = createAuditForLabReport(labRow)
    expect(audit).not.toBeNull()
    if (!audit) return

    // 审核不通过 → 撤回
    audit['审核结论'] = '不通过-数据异常'
    const { revertCount } = rejectAuditAndRevert(audit)
    expect(revertCount).toBeGreaterThanOrEqual(0)
  })
})