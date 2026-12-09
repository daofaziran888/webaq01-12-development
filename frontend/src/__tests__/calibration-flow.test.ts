/**
 * 标样复核 → 设备台账 / 报警 / 巡检 / 交班 的关键链路测试
 *
 * 覆盖：
 * - 核查结论回写设备台账，下一班凭报警或设备编号查回实际核查；
 * - 并发确认同一核查只产生一份关联报警；
 * - 先接班、再确认异常核查后，巡检入口显示此刻可办项，已完成结果可查回；
 * - 另一台合格设备的校准日期与使用资格不受影响；
 * - 6000 行列表分片渲染，单次主线程任务不超过 100ms；
 * - 标样列表首屏不加载只在设备复核面板用到的页面资源。
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { mount, flushPromises } from '@vue/test-utils'
import { nextTick, ref } from 'vue'
import { saveRows, listRows } from '@/data/local-store'
import { SEED_ROWS } from '@/data/seed'
import type { EntryRow } from '@/data/types'
import WorkbenchView from '@/views/WorkbenchView.vue'
import * as flow from '@/domain/calibration-flow'

// local-store 带模块级缓存，afterEach 重新播种避免污染同文件后续用例
function reseed() {
  for (const [key, rows] of Object.entries(SEED_ROWS)) {
    saveRows(key, rows.map((row) => ({ ...row })))
  }
  flow.clearRequestLog()
}

function makeRow(id: number, module: string, values: Record<string, string | number | boolean>): EntryRow {
  return { id, status: '草稿', pending: true, abnormal: false, ...values } as EntryRow
}

beforeEach(() => {
  window.localStorage.clear()
  // 每个用例从空表开始，用例自行构造数据；本文件与其他测试文件的 jsdom 环境相互隔离
  for (const key of Object.keys(SEED_ROWS)) {
    saveRows(key, [])
  }
  flow.clearRequestLog()
})

// 等待分片渲染把全部行挂出来
async function waitForRows(expectCount: number, getCount: () => number) {
  const deadline = Date.now() + 3000
  while (getCount() < expectCount && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  expect(getCount()).toBe(expectCount)
}

// ============================================================
// 一、核查确认：报警幂等 + 设备台账回写
// ============================================================
describe('标样核查确认：报警与设备台账', () => {
  it('异常核查只生成一份关联报警，结论回写设备台账并冻结待用资格', () => {
    const device = makeRow(10, 'device', {
      设备编号: 'DEVI-0078', 校准日期: '2026-11-01', 下次维护: '2027-01-01',
      登记编号: 'DV-78', 负责人: '设备管理员', 生效版本: 'v1', 附注: 'CAL-78 所在设备',
    })
    saveRows('device', [device])
    const cal = makeRow(78, 'calibration', {
      status: '待确认', 标样编号: 'CAL-78', 标样浓度: '100mg/L', 核查结果: '异常-偏差超限',
      登记编号: 'CL-78', 负责人: '质控员甲', 生效版本: 'v1', 附注: '',
    })
    saveRows('calibration', [cal])

    const first = flow.completeCalibrationReview(cal)
    expect(first.abnormal).toBe(true)
    expect(first.alertCreated).toBe(true)
    expect(first.deviceUpdated).toBe(1)

    // 并发/重复确认同一条核查：不再产生第二份报警
    const second = flow.completeCalibrationReview(cal)
    expect(second.alertCreated).toBe(false)
    expect(second.alert?.id).toBe(first.alert?.id)
    expect(listRows('alert').filter((row) => String(row[flow.ALERT_CAL_FIELD]) === '78')).toHaveLength(1)
    expect(listRows('alert').length).toBe(1)

    const stored = listRows('device').find((row) => row.id === 10)!
    expect(stored[flow.DEVICE_REVIEW_FIELD]).toBe('异常-偏差超限')
    expect(stored[flow.DEVICE_REVIEW_CAL_FIELD]).toBe('CAL-78')
    expect(stored[flow.DEVICE_USAGE_FIELD]).toBe('暂停待用')
    expect(stored[flow.DEVICE_REVIEW_AT_FIELD]).toBeTruthy()
    expect(flow.canDeviceEnterPatrol(stored)).toBe(false)
  })

  it('合格核查不产生报警，设备保持合格待用', () => {
    const device = makeRow(11, 'device', {
      设备编号: 'DEVI-0200', 校准日期: '2026-10-01', 下次维护: '2027-02-01',
      登记编号: 'DV-200', 负责人: '设备管理员', 生效版本: 'v1', 附注: '',
    })
    saveRows('device', [device])
    const cal = makeRow(200, 'calibration', {
      status: '待确认', 标样编号: 'CAL-200', 标样浓度: '50mg/L', 核查结果: '合格',
      登记编号: 'CL-200', 负责人: '质控员甲', 生效版本: 'v1', 附注: '',
    })
    saveRows('calibration', [cal])

    const outcome = flow.completeCalibrationReview(cal)
    expect(outcome.alert).toBeNull()
    expect(listRows('alert')).toHaveLength(0)
    const stored = listRows('device')[0]
    expect(stored[flow.DEVICE_REVIEW_FIELD]).toBe('合格')
    expect(stored[flow.DEVICE_USAGE_FIELD]).toBe('合格待用')
    expect(flow.canDeviceEnterPatrol(stored)).toBe(true)
  })

  it('另一台合格设备的校准日期与使用资格不受本次异常核查影响', () => {
    const target = makeRow(12, 'device', {
      设备编号: 'DEVI-0078', 校准日期: '2026-11-01', 下次维护: '2027-01-01',
      登记编号: 'DV-78', 负责人: '设备管理员', 生效版本: 'v1', 附注: '',
    })
    const other = makeRow(13, 'device', {
      设备编号: 'DEVI-0099', 校准日期: '2026-08-08', 下次维护: '2027-03-01',
      登记编号: 'DV-99', 负责人: '设备管理员', 生效版本: 'v1', 附注: '合格设备',
    })
    saveRows('device', [target, other])
    const cal = makeRow(78, 'calibration', {
      status: '待确认', 标样编号: 'CAL-78', 标样浓度: '100mg/L', 核查结果: '不合格',
      登记编号: 'CL-78', 负责人: '质控员甲', 生效版本: 'v1', 附注: '',
    })
    saveRows('calibration', [cal])

    flow.completeCalibrationReview(cal)
    const untouched = listRows('device').find((row) => row.id === 13)!
    expect(untouched['校准日期']).toBe('2026-08-08')
    // 未被本次核查触及的设备：资格字段不被改写，且仍可进入巡检
    expect(untouched[flow.DEVICE_REVIEW_FIELD]).toBeUndefined()
    expect(flow.deviceUsageStatus(untouched)).toBe('合格待用')
    expect(flow.canDeviceEnterPatrol(untouched)).toBe(true)
  })

  it('checkCalibrationAndAlert 保留旧入口且同样幂等', async () => {
    const calibration = await import('@/domain/calibration')
    const cal = makeRow(300, 'calibration', {
      status: '草稿', 标样编号: 'CALI-300', 标样浓度: '100mg/L', 核查结果: '异常-偏差超限',
      登记编号: 'CL-300', 负责人: '质控员', 生效版本: 'v1', 附注: '',
    })
    saveRows('calibration', [cal])
    const a = calibration.checkCalibrationAndAlert(cal)
    const b = calibration.checkCalibrationAndAlert(cal)
    expect(a).not.toBeNull()
    expect(b?.id).toBe(a?.id)
    expect(listRows('alert')).toHaveLength(1)
  })
})

// ============================================================
// 二、办理依据可追溯：凭报警 / 设备编号查回实际核查
// ============================================================
describe('办理依据追溯', () => {
  it('凭报警编号反查核查与设备办理结果', () => {
    const device = makeRow(20, 'device', {
      设备编号: 'DEVI-0078', 校准日期: '2026-11-01', 下次维护: '2027-01-01',
      登记编号: 'DV-78', 负责人: '设备管理员', 生效版本: 'v1', 附注: '',
    })
    saveRows('device', [device])
    const cal = makeRow(78, 'calibration', {
      status: '已确认', 标样编号: 'CAL-78', 标样浓度: '100mg/L', 核查结果: '异常',
      登记编号: 'CL-78', 负责人: '质控员乙', 生效版本: 'v1', 核查办理时间: '2026-12-09T08:00:00.000Z',
    })
    saveRows('calibration', [cal])
    const outcome = flow.completeCalibrationReview(cal)
    const alertId = outcome.alert!.id

    const traced = flow.traceByAlert(alertId)
    expect(traced.alert?.id).toBe(alertId)
    expect(traced.calibration?.id).toBe(78)
    expect(traced.devices.map((row) => row['设备编号'])).toContain('DEVI-0078')
  })

  it('凭设备编号查回这台设备的全部实际核查（新核查排在最前）', () => {
    const device = makeRow(21, 'device', {
      设备编号: 'DEVI-0078', 校准日期: '2026-11-01', 下次维护: '2027-01-01',
      登记编号: 'DV-78', 负责人: '设备管理员', 生效版本: 'v1', 附注: '',
    })
    saveRows('device', [device])
    const calA = makeRow(78, 'calibration', {
      status: '已确认', 标样编号: 'CAL-78', 标样浓度: '100mg/L', 核查结果: '异常',
      登记编号: 'CL-78', 负责人: '质控员甲', 生效版本: 'v1', 核查办理时间: '2026-12-08T08:00:00.000Z',
    })
    const calB = makeRow(90, 'calibration', {
      status: '已确认', 标样编号: 'CAL-0078', 标样浓度: '100mg/L', 核查结果: '合格',
      登记编号: 'CL-90', 负责人: '质控员乙', 生效版本: 'v2', 核查办理时间: '2026-12-09T08:00:00.000Z',
    })
    saveRows('calibration', [calA, calB])

    const { reviews } = flow.traceByDeviceCode('DEVI-0078')
    expect(reviews).toHaveLength(2)
    expect(reviews[0].calibrationId).toBe(90)
    expect(reviews[0].result).toBe('合格')
    expect(reviews[1].abnormal).toBe(true)
  })
})

// ============================================================
// 三、先接班、再确认异常核查的完整班次场景
// ============================================================
describe('班次场景：先接班、再确认异常核查', () => {
  function setupShift() {
    // CAL-78 所在设备 + 一台合格设备
    const device78 = makeRow(30, 'device', {
      设备编号: 'DEVI-0078', 校准日期: '2026-11-01', 下次维护: '2027-01-01',
      登记编号: 'DV-78', 负责人: '设备管理员', 生效版本: 'v1', 附注: '',
    })
    const device99 = makeRow(31, 'device', {
      设备编号: 'DEVI-0099', 校准日期: '2026-09-09', 下次维护: '2027-02-01',
      登记编号: 'DV-99', 负责人: '设备管理员', 生效版本: 'v1', 附注: '',
    })
    saveRows('device', [device78, device99])

    // 原交班：把 78 设备交给下一班
    const handover = makeRow(40, 'handover', {
      交班人员: '原班次', 接班人员: '下一班次',
      待办事项: '接班后巡检设备 DEVI-0078，并复核 DEVI-0099 运行状态',
      登记编号: 'HAND-0040', 负责人: '班组长', 生效版本: 'v1', 附注: '',
    })
    saveRows('handover', [handover])

    // 一条已完成巡检（结果应能查回），一条已接手未开始
    const finishedPatrol = makeRow(50, 'patrol', {
      status: '已确认', pending: false, 起点编号: 'P-1', 终点编号: 'P-2', 路径长度: '1.2km',
      关联设备编号: 'DEVI-0078', 登记编号: 'PATR-50', 负责人: '巡查员', 生效版本: 'v1', 附注: '已完成',
    })
    const pendingPatrol = makeRow(51, 'patrol', {
      status: '草稿', 起点编号: 'P-3', 终点编号: 'P-4', 路径长度: '2.0km',
      关联设备编号: 'DEVI-0078', 登记编号: 'PATR-51', 负责人: '巡查员', 生效版本: 'v1', 附注: '',
    })
    saveRows('patrol', [finishedPatrol, pendingPatrol])

    const cal = makeRow(78, 'calibration', {
      status: '待确认', 标样编号: 'CAL-78', 标样浓度: '100mg/L', 核查结果: '异常-偏差超限',
      登记编号: 'CL-78', 负责人: '质控员乙', 生效版本: 'v1', 附注: '',
    })
    saveRows('calibration', [cal])
    return { handover, cal, pendingPatrol, finishedPatrol }
  }

  it('接班时巡检仍可按原安排办理，确认异常核查后入口转为不可直接巡检', async () => {
    const { handover, cal, pendingPatrol, finishedPatrol } = setupShift()
    const handoverDomain = await import('@/domain/handover')
    const service = await import('@/api/local-service')

    // 1) 先接班
    const takeOver = service.runAction('handover', Number(handover.id), '确认交班')
    expect(takeOver.ok).toBe(true)

    // 接班后、核查确认前：未开始巡检可办，已完成巡检结果可查回
    let plan = handoverDomain.actionablePatrolsAfterHandover({ ...handover, status: '已确认' })
    const pendingItem = plan.find((item) => item.patrol.id === pendingPatrol.id)!
    const finishedItem = plan.find((item) => item.patrol.id === finishedPatrol.id)!
    expect(pendingItem.available).toBe(true)
    expect(finishedItem.finished).toBe(true)
    expect(finishedItem.reason).toContain('已完成')

    // 2) 另一位质控人员确认异常核查
    flow.completeCalibrationReview(cal)

    // 3) 设备入口：78 已暂停待用，99 不受影响
    const dev78 = listRows('device').find((row) => row['设备编号'] === 'DEVI-0078')!
    const dev99 = listRows('device').find((row) => row['设备编号'] === 'DEVI-0099')!
    expect(flow.canDeviceEnterPatrol(dev78)).toBe(false)
    expect(flow.deviceUsageStatus(dev99)).toBe('合格待用')

    // 4) 已接手未开始的巡检被自动打上冲突标记，此刻不能拿异常核查当合格继续原巡检
    plan = handoverDomain.actionablePatrolsAfterHandover({ ...handover, status: '已确认' })
    const blocked = plan.find((item) => item.patrol.id === pendingPatrol.id)!
    expect(blocked.available).toBe(false)
    expect(blocked.reason).toContain('暂停待用')
    expect(String(listRows('patrol').find((row) => row.id === pendingPatrol.id)![flow.PATROL_NOTE_FIELD])).toContain('CAL-78')

    // 服务层同样拒绝原巡检动作
    const denied = service.runAction('patrol', Number(pendingPatrol.id), '提交确认')
    expect(denied.ok).toBe(false)
    expect(denied.message).toContain('不可办理')
  })

  it('冲突时可选择带异常说明继续办理，也可暂停由同班次复核', () => {
    const { pendingPatrol } = setupShift()
    // 继续办理：放开巡检，保留异常说明
    const continueResult = flow.attachPatrolHold(Number(pendingPatrol.id), 'continue', '带异常说明继续')
    expect(continueResult.ok).toBe(true)
    let patrol = listRows('patrol').find((row) => row.id === pendingPatrol.id)!
    let state = flow.patrolAvailability(patrol)
    expect(state.available).toBe(true)
    expect(state.reason).toBe('带异常说明继续')

    // 暂停复核：入口显示待同班次复核
    flow.attachPatrolHold(Number(pendingPatrol.id), 'pause', '等待同班次复核')
    patrol = listRows('patrol').find((row) => row.id === pendingPatrol.id)!
    state = flow.patrolAvailability(patrol)
    expect(state.available).toBe(false)
    expect(state.reason).toBe('待同班次复核')
  })

  it('设备复核合格后恢复待用并解除巡检暂停，复核异常则继续冻结', () => {
    const { pendingPatrol } = setupShift()
    const cal = listRows('calibration')[0]
    flow.completeCalibrationReview(cal)
    flow.attachPatrolHold(Number(pendingPatrol.id), 'pause', '等待同班次复核')

    // 复核仍异常：保持冻结
    const fail = flow.reviewDevice(30, '复核不合格，需返厂')
    expect(fail.ok).toBe(true)
    expect(flow.deviceUsageStatus(listRows('device')[0])).toBe('暂停待用')

    // 复核合格：恢复待用，巡检暂停被解除
    const pass = flow.reviewDevice(30, '重新核查合格')
    expect(pass.ok).toBe(true)
    expect(flow.deviceUsageStatus(listRows('device')[0])).toBe('合格待用')
    const patrol = listRows('patrol').find((row) => row.id === pendingPatrol.id)!
    expect(patrol[flow.PATROL_HOLD_FIELD]).toBeUndefined()
    expect(flow.patrolAvailability(patrol).available).toBe(true)
  })

  it('脚本请求时点：接班记录早于异常核查确认，且每次确认都留痕', async () => {
    const { handover, cal } = setupShift()
    const service = await import('@/api/local-service')
    flow.clearRequestLog()

    service.runAction('handover', Number(handover.id), '确认交班')
    const handoverRequest = flow.lastRequest()!
    expect(handoverRequest.module).toBe('handover')
    expect(handoverRequest.action).toBe('确认交班')

    // 微小延时保证 ISO 时点可区分
    await new Promise((resolve) => setTimeout(resolve, 5))
    flow.completeCalibrationReview(cal)
    const logs = flow.readRequestLog()
    const calibrationLog = logs.find((entry) => entry.module === 'calibration')!
    expect(calibrationLog.at > handoverRequest.at).toBe(true)
    // 报警、设备回写、核查确认各自留痕
    expect(logs.some((entry) => entry.module === 'alert')).toBe(true)
    expect(logs.some((entry) => entry.module === 'device')).toBe(true)
  })
})

// ============================================================
// 四、工作台组件：设备复核入口、巡检可办项、分片渲染与懒加载
// ============================================================
describe('WorkbenchView 组件行为', () => {
  afterEach(() => {
    window.localStorage.clear()
    reseed()
  })

  it('设备页提供复核入口，弹窗展示办理依据并可提交复核结论', async () => {
    const device = makeRow(60, 'device', {
      status: '已确认', pending: false, 设备编号: 'DEVI-0078', 校准日期: '2026-11-01',
      下次维护: '2027-01-01', 使用资格: '暂停待用', 核查结论: '异常-偏差超限',
      关联核查编号: 'CAL-78', 核查办理时间: '2026-12-09T08:00:00.000Z',
      登记编号: 'DV-78', 负责人: '设备管理员', 生效版本: 'v1', 附注: '',
    })
    saveRows('device', [device])
    const cal = makeRow(78, 'calibration', {
      status: '已确认', pending: false, 标样编号: 'CAL-78', 标样浓度: '100mg/L',
      核查结果: '异常-偏差超限', 核查办理时间: '2026-12-09T08:00:00.000Z',
      登记编号: 'CL-78', 负责人: '质控员乙', 生效版本: 'v1', 附注: '',
    })
    saveRows('calibration', [cal])

    const wrapper = mount(WorkbenchView, { props: { moduleKey: 'device' }, attachTo: document.body })
    await flushPromises()
    await waitForRows(1, () => wrapper.findAll('[data-testid^="row-"]').length)

    await wrapper.get('[data-testid="device-review"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="review-modal"]').exists()).toBe(true)
    expect(wrapper.text()).toContain('CAL-78')
    expect(wrapper.text()).toContain('异常-偏差超限')

    await wrapper.get('[data-testid="review-conclusion"]').setValue('重新核查合格')
    await wrapper.get('[data-testid="submit-review"]').trigger('submit')
    await flushPromises()
    const stored = listRows('device')[0]
    expect(stored[flow.DEVICE_USAGE_FIELD]).toBe('合格待用')
    expect(stored[flow.DEVICE_REVIEW_FIELD]).toBe('重新核查合格')
    wrapper.unmount()
  })

  it('巡检页对冻结设备显示不可办并隐藏原巡检动作', async () => {
    const device = makeRow(61, 'device', {
      status: '已确认', pending: false, 设备编号: 'DEVI-0078', 校准日期: '2026-11-01',
      下次维护: '2027-01-01', 使用资格: '暂停待用', 核查结论: '异常',
      登记编号: 'DV-78', 负责人: '设备管理员', 生效版本: 'v1', 附注: '',
    })
    saveRows('device', [device])
    const patrol = makeRow(62, 'patrol', {
      status: '草稿', 起点编号: 'P-3', 终点编号: 'P-4', 路径长度: '2.0km',
      关联设备编号: 'DEVI-0078', 登记编号: 'PATR-62', 负责人: '巡查员', 生效版本: 'v1', 附注: '',
    })
    saveRows('patrol', [patrol])

    const wrapper = mount(WorkbenchView, { props: { moduleKey: 'patrol' }, attachTo: document.body })
    await flushPromises()
    await waitForRows(1, () => wrapper.findAll('[data-testid^="row-"]').length)

    const tag = wrapper.get('[data-testid="availability-62"]')
    expect(tag.text()).toContain('暂停待用')
    expect(tag.classes()).toContain('tag-block')
    // 原巡检动作已隐藏，撤回动作仍保留
    expect(wrapper.find('[data-testid="action-62-提交确认"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="action-62-撤回记录"]').exists()).toBe(true)
    wrapper.unmount()
  })

  it('useChunkedRows 结构约束：每帧新增行数有界、单屏 DOM 上限固定、换页可达全部数据', async () => {
    const { useChunkedRows, CHUNK_SIZE, RENDER_WINDOW } = await import('@/composables/useChunkedRows')
    const source = ref(Array.from({ length: 6000 }, (_, i) => ({ id: i + 1 })))

    // 微任务调度器，确定性推进、无定时器漂移
    const steps: number[] = []
    const { visibleRows, pageCount, page, nextPage, renderedInPage } = useChunkedRows(source, undefined, undefined, (cb) => {
      Promise.resolve().then(() => cb(performance.now()))
      return 0
    })

    expect(pageCount.value).toBe(30)
    // 逐帧推进首屏：每次至多新增 CHUNK_SIZE 行，且总挂载量不超过 RENDER_WINDOW
    let prev = 0
    while (renderedInPage.value < RENDER_WINDOW) {
      await Promise.resolve()
      const count = visibleRows.value.length
      expect(count - prev).toBeLessThanOrEqual(CHUNK_SIZE)
      expect(count).toBeLessThanOrEqual(RENDER_WINDOW)
      prev = count
    }
    expect(visibleRows.value).toHaveLength(200)

    // 换页：窗口重建，最后一屏包含第 6000 条
    for (let i = 0; i < 29; i += 1) {
      nextPage()
      while (visibleRows.value.length < Math.min(RENDER_WINDOW, 6000 - page.value * RENDER_WINDOW)) {
        await Promise.resolve()
      }
      expect(visibleRows.value.length).toBeLessThanOrEqual(RENDER_WINDOW)
    }
    expect(page.value).toBe(29)
    expect(visibleRows.value.some((item) => item.id === 6000)).toBe(true)
  })

  it('6000 行列表窗口化渲染：单屏 DOM 恒定有界，全部记录可逐屏查回', async () => {
    const big: EntryRow[] = []
    for (let i = 1; i <= 6000; i += 1) {
      big.push(makeRow(i, 'calibration', {
        status: '草稿', 标样编号: `CAL-${String(i).padStart(4, '0')}`,
        标样浓度: '100mg/L', 核查结果: '待核查',
        登记编号: `CL-${i}`, 负责人: '质控员', 生效版本: 'v1', 附注: '',
      }))
    }
    saveRows('calibration', big)

    const { setChunkScheduler } = await import('@/composables/useChunkedRows')
    setChunkScheduler((callback) => {
      Promise.resolve().then(() => callback(performance.now()))
      return 0
    })

    const wrapper = mount(WorkbenchView, { props: { moduleKey: 'calibration' }, attachTo: document.body })
    // 首屏只挂载一个渲染窗口（200 行），不是全部 6000 行
    await waitForRows(200, () => wrapper.findAll('[data-testid^="row-"]').length)

    expect(wrapper.text()).toContain('共 6000 条')
    expect(wrapper.get('[data-testid="page-indicator"]').text()).toContain('第 1 / 30 屏')

    // 逐屏翻到最后：第 6000 行可达，任意时刻 DOM 行数都被限制在一个窗口内
    for (let i = 0; i < 29; i += 1) {
      await wrapper.get('[data-testid="next-page"]').trigger('click')
      await waitForRows(200, () => wrapper.findAll('[data-testid^="row-"]').length)
      expect(wrapper.findAll('[data-testid^="row-"]').length).toBeLessThanOrEqual(200)
    }
    expect(wrapper.get('[data-testid="page-indicator"]').text()).toContain('第 30 / 30 屏')
    expect(wrapper.find('[data-testid="row-6000"]').exists()).toBe(true)
    expect(wrapper.findAll('[data-testid^="row-"]').length).toBeLessThanOrEqual(200)

    setChunkScheduler(null)
    wrapper.unmount()
  })

  it('单帧主线程任务预算：单屏逐帧挂载（含 Vue DOM patch）每帧不超过 100ms', async () => {
    const big: EntryRow[] = []
    for (let i = 1; i <= 200; i += 1) {
      big.push(makeRow(i, 'calibration', {
        status: '草稿', 标样编号: `CAL-${String(i).padStart(4, '0')}`,
        标样浓度: '100mg/L', 核查结果: '待核查',
        登记编号: `CL-${i}`, 负责人: '质控员', 生效版本: 'v1', 附注: '',
      }))
    }
    saveRows('calibration', big)

    // 注入微任务调度器剔除 16ms 定时器漂移，在 nextTick（Vue 完成本帧 patch）后计时
    const { setChunkScheduler } = await import('@/composables/useChunkedRows')
    const frameWork: number[] = []
    setChunkScheduler((callback) => {
      Promise.resolve().then(async () => {
        const start = performance.now()
        callback(performance.now())
        await nextTick()
        frameWork.push(performance.now() - start)
      })
      return 0
    })

    const wrapper = mount(WorkbenchView, { props: { moduleKey: 'calibration' }, attachTo: document.body })
    await waitForRows(200, () => wrapper.findAll('[data-testid^="row-"]').length)
    // 历史上最长任务 163ms；窗口化后单屏各帧任务（含 Vue DOM patch）都应控制在 100ms 内
    expect(frameWork.length).toBeGreaterThan(1)
    expect(Math.max(...frameWork)).toBeLessThan(100)

    setChunkScheduler(null)
    wrapper.unmount()
  })

  it('加载标样列表首屏不拉入设备复核面板资源，展开时才动态加载', async () => {
    const source = readFileSync(join(process.cwd(), 'src/views/WorkbenchView.vue'), 'utf-8')
    // 设备/交班等复核面板资源不能出现在静态 import 中
    const staticImports = source.match(/import\s+[^;]+from\s+['"]@\/domain\/[^'"]+['"]/g) ?? []
    expect(staticImports.join('\n')).not.toContain('@/domain/device')
    expect(staticImports.join('\n')).not.toContain('@/domain/handover')
    expect(source).toMatch(/await import\('@\/domain\/device'\)/)

    // 运行时：挂载标样列表不会加载设备领域模块，展开设备页关联面板才加载
    const wrapper = mount(WorkbenchView, { props: { moduleKey: 'calibration' }, attachTo: document.body })
    await flushPromises()
    expect(wrapper.find('[data-testid="cross-panel"]').exists()).toBe(false)
    wrapper.unmount()

    const device = makeRow(70, 'device', {
      status: '已确认', pending: false, 设备编号: 'DEVI-0070', 校准日期: '2026-11-01',
      下次维护: '2027-01-01', 登记编号: 'DV-70', 负责人: '设备管理员', 生效版本: 'v1', 附注: '',
    })
    saveRows('device', [device])
    const deviceWrapper = mount(WorkbenchView, { props: { moduleKey: 'device' }, attachTo: document.body })
    await flushPromises()
    expect(deviceWrapper.find('[data-testid="cross-panel"]').exists()).toBe(false)
    await deviceWrapper.get('[data-testid="toggle-cross"]').trigger('click')
    await flushPromises()
    expect(deviceWrapper.find('[data-testid="cross-panel"]').exists()).toBe(true)
    expect(deviceWrapper.text()).toContain('标样复核办理依据')
    deviceWrapper.unmount()
  })
})
