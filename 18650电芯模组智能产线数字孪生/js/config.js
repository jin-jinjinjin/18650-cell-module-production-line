/* ============================================================
 * config.js — 全项目唯一数据源
 * 所有尺寸/节拍/情景/视角/图层/夹具/演示脚本集中在此，
 * 其他模块禁止复制第二份数字。
 * 数据来源：<cwd>/参赛材料v1/智能产线设计方案_v1.md
 *   - 工位 CT：表 6-1（方案预估）
 *   - 产能情景：表 6-2（预估）
 *   - 分区面积：表 4-1（预估）
 *   - 自制夹具：表 9-1
 * 口径：12 道工序；折返翻转 T 为辅助转运工位，
 *       工时/线平衡按 13 个作业工位核算。
 * ============================================================ */
window.TW = window.TW || {};

/* ---------- 事件总线（模块间唯一通信通道） ---------- */
TW.Bus = {
  _handlers: {},
  on(name, fn) {
    (this._handlers[name] = this._handlers[name] || []).push(fn);
    return () => this.off(name, fn);
  },
  off(name, fn) {
    const list = this._handlers[name];
    if (!list) return;
    const i = list.indexOf(fn);
    if (i >= 0) list.splice(i, 1);
  },
  emit(name, payload) {
    const list = this._handlers[name];
    if (!list) return;
    list.slice().forEach(fn => {
      try { fn(payload); } catch (e) { console.error('[Bus]', name, e); }
    });
  }
};

/* ---------- 配色（浅灰工业风 + 橙色强调） ---------- */
TW.Config = {
  VERSION: '1.0.0',

  COLORS: {
    bg: 0xdfe5e8,
    fog: 0xe6ebee,
    ground: 0xc8ccce,
    groundLight: 0xd6dadd,
    grid: 0xb9bfc3,
    steel: 0xc9ced1,
    steelDark: 0x9aa1a6,
    dark: 0x3a4046,
    frame: 0xdfe3e5,
    panel: 0xeef1f2,
    conveyor: 0x9aa0a6,
    conveyorDark: 0x6b7278,
    robot: 0xf0ebe0,
    robotJoint: 0x30363b,
    press: 0x2f4a3a,
    welder: 0x4a5055,
    welderHead: 0xb0b6bc,
    rack: 0xaeb4ba,
    fence: 0xd5d9db,
    glass: 0xe8eef1,
    cell: 0x4a8fbf,
    cellCap: 0xcdd2d6,
    busbar: 0xcdd2d6,
    insulator: 0xd8c8a0,
    pallet: 0x8f969c,
    agv: 0xe8730c,
    accent: 0xe8730c,
    warn: 0xd9534f,
    ok: 0x3f9e6a,
    info: 0x3f7fa6,
    /* ---- 地面 / 安全 / 发光 / 金属 ---- */
    floorBase: 0xc8ccce,
    floorSheen: 0xd9dde0,
    safety: 0xe8b427,        // 通道黄线
    safetyDark: 0x8a6a12,
    walkway: 0x7fa87f,       // 绿色人行通道
    cabinet: 0xd8dde2,
    cabinetDark: 0xb8c0c6,
    screen: 0x3fa9d8,
    lampRed: 0xff4d4d,
    lampAmber: 0xffb347,
    lampGreen: 0x4ce08a,
    chrome: 0xc6cacd,
    rubber: 0x2a2d30,
    truss: 0xc3cad1,
    copper: 0xc4703a,
    markerZoneA: 0x4f86a8,
    markerZoneB: 0x3f8f74,
    markerZoneC: 0xb0782c,
    markerZoneD: 0x7a63a8,
    markerZoneE: 0xa05062
  },

  /* ---------- 尺寸基线（单位 m） ---------- */
  DIMS: {
    siteW: 16.0,            // 厂房地面宽度（包络 0.4–15.6）
    siteD: 10.4,            // 厂房地面进深（包络 0.4–9.8）
    siteArea: 143,          // 设备包络面积 15.2 × 9.4
    planArea: 143,          // 新布局规划口径
    areaLimit: 200,         // 赛题硬约束
    maxHeight: 3.5,         // 设备/桁架最高点
    heightLimit: 5,         // 赛题硬约束
    conveyorTop: 0.75,
    conveyorWidth: 0.6,
    pallet: 0.42,
    fenceHeight: 1.8,
    northZ: 2.0,
    southZ: 8.0,
    lineStartX: 1.6,
    lineEndX: 15.0,
    southEndX: 3.2,
    foldX: 15.0,
    foldZ: 5.0,
    minGap: 0.46,           // 倍速链积放最小中心间距 = 工装板 0.42m + 0.04m 安全间隙
    module: {
      cols: 10,
      rows: 5,
      cells: 50,
      pitchX: 0.0195,
      pitchZ: 0.0195,
      cellR: 0.009,
      cellH: 0.065,
      w: 0.2,
      d: 0.11,
      h: 0.095
    },
    /* 功能分区地面标线（演示用工程近似，面积口径见表 4-1）
       五块矩形互不重叠，各自覆盖对应工位；下标单位 m */
    zones: [
      { key: 'infeed', name: '分选装盘端', area: 17, x: 0.6, z: 0.4, w: 4.8, d: 3.6, color: 'markerZoneA' },
      { key: 'positive', name: '正极作业列', area: 31, x: 5.4, z: 0.4, w: 10.0, d: 3.1, color: 'markerZoneB' },
      { key: 'fold', name: '折返翻转区', area: 5, x: 14.0, z: 3.5, w: 1.8, d: 3.0, color: 'markerZoneC' },
      { key: 'negative', name: '负极作业列', area: 29, x: 4.0, z: 6.5, w: 11.6, d: 2.5, color: 'markerZoneB' },
      { key: 'outfeed', name: '下线缓存与AGV', area: 12, x: 0.6, z: 6.2, w: 3.4, d: 3.6, color: 'markerZoneD' }
    ]
  },

  /* ---------- 13 个作业工位（12 工序 + 1 辅助转运） ---------- */
  STATIONS: [
    {
      idx: 0, id: 'S1', no: '1', name: '电芯分选', short: '分选', type: 'sort',
      x: 1.8, z: 2.0, side: 'N', ct: 30, process: true, bottleneck: false,
      desc: '极性/长度/划痕检测；反向件 180° 换向；缺陷件推杆剔废至双层料道。'
    },
    {
      idx: 1, id: 'S2', no: '2', name: '电芯装盘', short: '装盘', type: 'tray',
      x: 3.8, z: 2.0, side: 'N', ct: 20, process: true, bottleneck: false,
      desc: '10 联真空吸爪每次 10 枚、共 5 次，按 10×5 正极朝上装入 50 格托盘。'
    },
    {
      idx: 2, id: 'S3', no: '3', name: '下支架安装', short: '下支架', type: 'lowerBracket',
      x: 5.8, z: 2.0, side: 'N', ct: 10, process: true, bottleneck: false,
      desc: '堆叠料仓自动分料，机器人取件放入工装板一面两销夹具。'
    },
    {
      idx: 3, id: 'S4', no: '4', name: '电芯装入下支架', short: '电芯装入', type: 'cellInsert',
      x: 7.6, z: 2.0, side: 'N', ct: 25, process: true, bottleneck: false,
      desc: '托盘与下支架对位，伺服顶升经 50 导柱整盘压入，压力-位移监控。'
    },
    {
      idx: 4, id: 'S5', no: '5', name: '上支架安装（压装）', short: '上支架', type: 'upperBracket',
      x: 9.4, z: 2.0, side: 'N', ct: 15, process: true, bottleneck: false,
      desc: '机器人取件 + 视觉引导放置，伺服压机卡扣压装，压力-位移判定锁合。'
    },
    {
      idx: 5, id: 'S6', no: '6', name: '正极汇流排安装', short: '正汇流排', type: 'busbarPos',
      x: 11.2, z: 2.0, side: 'N', ct: 12, process: true, bottleneck: false,
      desc: '料仓取件→治具预定位→机器人放置，到位传感器确认。'
    },
    {
      idx: 6, id: 'S7', no: '7', name: '正极汇流排焊接', short: '正焊接', type: 'weldPos',
      x: 13.0, z: 2.0, side: 'N', ct: 35, process: true, bottleneck: true,
      desc: '数控电阻点焊专机 50 点顺序焊，电流监控与焊点计数放行。'
    },
    {
      idx: 7, id: 'S8', no: '8', name: '正极绝缘板安装（压装）', short: '正绝缘板', type: 'insulPos',
      x: 14.8, z: 2.0, side: 'N', ct: 12, process: true, bottleneck: false,
      desc: '视觉对位后均压压装，压力监控，与上支架锁紧。'
    },
    {
      idx: 8, id: 'TF', no: '—', name: '折返 + 180°翻转', short: '折返翻转', type: 'flip',
      x: 15.0, z: 5.0, side: 'F', ct: 8, process: false, bottleneck: false, aux: true,
      desc: '龙门桁架抓手从北列末端取件，横跨两列过程中夹抱 180° 翻转，放置南列始端露出底面（辅助转运，非独立工序）。'
    },
    {
      idx: 9, id: 'S9', no: '9', name: '负极汇流排安装', short: '负汇流排', type: 'busbarNeg',
      x: 14.8, z: 8.0, side: 'S', ct: 12, process: true, bottleneck: false,
      desc: '同工序 6，倒置状态底面作业，抓手增加防掉保持。'
    },
    {
      idx: 10, id: 'S10', no: '10', name: '负极汇流排焊接', short: '负焊接', type: 'weldNeg',
      x: 13.0, z: 8.0, side: 'S', ct: 35, process: true, bottleneck: true,
      desc: '同工序 7，底面 50 点顺序焊；与正极焊站并列瓶颈。'
    },
    {
      idx: 11, id: 'S11', no: '11', name: '负极绝缘板安装（压装）', short: '负绝缘板', type: 'insulNeg',
      x: 11.2, z: 8.0, side: 'S', ct: 12, process: true, bottleneck: false,
      desc: '同工序 8，底面压装，压力监控 + 到位确认。'
    },
    {
      idx: 12, id: 'S12', no: '12', name: '电芯模组下线', short: '下线', type: 'unload',
      x: 9.4, z: 8.0, side: 'S', ct: 10, process: true, bottleneck: false,
      desc: '复位翻转后由 20kg 级机器人移入辊筒缓存线，与 AGV 握手对接。'
    }
  ],

  /* ---------- 4 种产能情景（表 6-2） ---------- */
  SCENARIOS: [
    { key: 'ideal',  name: '理想值',   ct: 35, output: 658, note: '纯数学上限参照，无波动' },
    { key: 'upper',  name: '上区间',   ct: 50, output: 460, note: '计波动后的乐观值' },
    { key: 'middle', name: '中值',     ct: 60, output: 380, note: '答辩默认情景' },
    { key: 'lower',  name: '下区间',   ct: 77, output: 300, note: '悲观值，触发优化措施' }
  ],
  DEFAULT_SCENARIO: 'middle',

  /* ---------- 6 个预设视角 ---------- */
  VIEWS: {
    overview: { name: '整线鸟瞰',   pos: [8.0, 14.0, 20.0], target: [8.0, 0.8, 5.0], dur: 1000 },
    sort:     { name: '分选区特写', pos: [1.8, 3.6, 6.6],   target: [1.8, 0.9, 2.0], dur: 900 },
    tray:     { name: '装盘合装区', pos: [4.6, 4.0, 6.8],   target: [4.6, 0.9, 2.0], dur: 900 },
    weldPos:  { name: '正极焊接区', pos: [10.9, 3.4, 5.8],  target: [10.9, 1.1, 2.0], dur: 900 },
    flip:     { name: '折返翻转区', pos: [15.0, 4.2, 10.6], target: [15.0, 0.9, 5.0], dur: 900 },
    agv:      { name: '下线AGV区',  pos: [2.4, 3.8, 11.4],  target: [3.4, 0.7, 8.0], dur: 900 }
  },
  VIEW_ORDER: ['overview', 'sort', 'tray', 'weldPos', 'flip', 'agv'],

  /* ---------- 图层 ---------- */
  LAYERS: [
    { key: 'fence',    name: '围栏 / 光栅', on: true },
    { key: 'rack',     name: '料仓', on: true },
    { key: 'shell',    name: '设备外壳', on: true },
    { key: 'markers',  name: '分区标线', on: true },
    { key: 'conveyor', name: '输送线体', on: true },
    { key: 'robot',    name: '机器人', on: true },
    { key: 'gantry',   name: '桁架', on: true },
    { key: 'agv',      name: 'AGV / 标签', on: true }
  ],

  /* ---------- 5 个核心动作特写 ---------- */
  ACTIONS: [
    { key: 'sortTurn',   name: '分选换向', station: 'S1',  dur: 4000, desc: '反向电芯在 V 型定位座上旋转 180°，视觉复检后回线。' },
    { key: 'trayLoad',   name: '电芯装盘', station: 'S2',  dur: 4000, desc: '10 联真空吸爪下降吸取 10 枚电芯，放入 50 格托盘，循环 5 次。' },
    { key: 'lowerBracket', name: '下支架安装', station: 'S3', dur: 4000, desc: '真空取放夹具下降吸取下支架，放置到工装板定位销。' },
    { key: 'cellInsert', name: '50 电芯顶升入孔', station: 'S4', dur: 5000, desc: '50 枚电芯经 50 导柱同步顶升，整盘压入下支架孔位。' },
    { key: 'clampPress', name: '卡扣压装', station: 'S5',  dur: 4000, desc: '伺服压机下压，上支架卡扣一次锁合，压力-位移曲线判定。' },
    { key: 'posBusbar',  name: '正汇流排安装', station: 'S6', dur: 4000, desc: '仿形吸附抓手下降吸取正汇流排，预定位放置到电芯上方。' },
    { key: 'posWeld',    name: '正极焊接', station: 'S7',  dur: 5000, desc: 'XY 龙门带动焊头扫描 50 焊点，逐点电阻焊。' },
    { key: 'posInsul',   name: '正绝缘板压装', station: 'S8', dur: 4000, desc: '伺服压头下压，正极绝缘板均压贴合。' },
    { key: 'flip',       name: '夹抱翻转', station: 'TF',   dur: 2000, desc: '夹抱机构夹持模组，回转 180° 露出下支架底面，进入负极作业列。' },
    { key: 'negBusbar',  name: '负汇流排安装', station: 'S9', dur: 4000, desc: '倒置抓手吸取负汇流排，放置到翻转后的下支架底面。' },
    { key: 'negWeld',    name: '负极焊接', station: 'S10', dur: 5000, desc: 'XY 龙门带动焊头扫描底面 50 焊点，逐点电阻焊。' },
    { key: 'negInsul',   name: '负绝缘板压装', station: 'S11', dur: 4000, desc: '伺服压头下压，负极绝缘板均压贴合。' },
    { key: 'agvDock',    name: 'AGV 对接', station: 'S12', dur: 5000, desc: 'AGV 驶入缓存线端部，顶升对接，信号握手后取货离场。' }
  ],

  /* ---------- 10 类自制夹具（表 9-1） ---------- */
  FIXTURES: [
    { id: 'F1', name: '电芯 10 联真空吸爪',  func: '装盘每次吸 10 枚', spec: '兼容 Φ18；吸头间距 18.5–20mm 可调（待校核）', material: '铝型材 + POM 吸头', process: '3D 打印验证 + 机加工' },
    { id: 'F2', name: '电芯分选换向转盘',    func: '反向电芯 180° 换向', spec: 'V 型定位 + 气动/伺服旋转；适配 Φ18×65', material: '45 钢 + 电木', process: '机加工' },
    { id: 'F3', name: '不合格品分料理道',    func: '异常电芯离线收集', spec: '双层滑槽 + 料箱；槽宽按 Φ18 + 间隙（待校核）', material: '铝型材', process: '3D 打印 + 机加工' },
    { id: 'F4', name: '50 格电芯装盘托盘',    func: '10×5 阵列承载、朝上防错', spec: '10×5 格；格距 18.5–20mm（待校核）', material: 'POM / 电木', process: '机加工 / 3D 打印' },
    { id: 'F5', name: '下/上支架定位夹具',   func: '全流程定位基准', spec: '一面两销、快换；销径/孔位按 STEP 实测（待核实）', material: '45 钢 / 铝合金', process: '机加工' },
    { id: 'F6', name: '电芯整盘顶升压入治具', func: '50 枚同步入孔', spec: '50 导柱导向 + 浮顶缓冲；导柱直径按支架孔径配', material: '45 钢 + 缓冲弹簧', process: '机加工' },
    { id: 'F7', name: '汇流排抓取/预定位抓手', func: '取放与预定位', spec: '仿形仿吸 + 磁吸辅助；件重 400g', material: '铝合金 + POM', process: '机加工 / 3D 打印' },
    { id: 'F8', name: '绝缘板压装模',        func: '均压压装', spec: '均压板 + 弹簧浮动接头', material: '铝合金 + 电木', process: '机加工' },
    { id: 'F9', name: '夹抱式在线翻转机',    func: '模组 180° 在线翻转', spec: '夹抱夹持 + 回转驱动；夹持范围按模组外形（待核实）', material: '铝型材 / 型钢', process: '机加工 + 标准回转件' },
    { id: 'F10', name: '线尾缓存辊筒线与AGV对接接口', func: '缓存与自动流转', spec: '辊筒 + 对接导向 + 信号握手；接口高度按 AGV 顶升高度配', material: '型钢 / 铝型材', process: '机加工 / 标准件组装' }
  ],

  /* ---------- 270s 自动演示脚本（10 段） ---------- */
  DEMO: {
    DURATION: 270,
    SEGMENTS: [
      { t0: 0,   t1: 15,  view: 'overview', title: '双列蛇形折返产线', caption: '18650 电芯模组智能产线：占地约 143㎡，双列蛇形折返，12 道工序单向贯通。' },
      { t0: 15,  t1: 45,  view: 'sort', action: 'sortTurn', title: '工序 1 · 电芯分选', caption: '视觉检测极性、长度与外观；反向件 180° 换向，缺陷件 100% 剔废。' },
      { t0: 45,  t1: 80,  view: 'tray', action: 'cellInsert', title: '工序 2–4 · 装盘与合装', caption: '10 联吸爪 5 次装满 50 格托盘，50 枚电芯整盘顶升压入下支架。' },
      { t0: 80,  t1: 110, view: 'weldPos', action: 'clampPress', title: '工序 5–6 · 上支架与正极汇流排', caption: '卡扣压装一次锁合，汇流排与 50 个极柱逐点对位。' },
      { t0: 110, t1: 140, view: 'weldPos', title: '工序 7 · 正极焊接', caption: '50 点顺序点焊，CT 35s，为全线瓶颈；焊点计数满 50 点放行。' },
      { t0: 140, t1: 165, view: 'flip', action: 'flip', title: '折返 + 180° 翻转', caption: '桁架抓手横跨两列并 180° 翻转，夹抱翻转露出下支架底面——辅助转运，不计入第 13 道工序。' },
      { t0: 165, t1: 195, station: 'S10', title: '工序 9–11 · 负极作业列', caption: '负极汇流排、50 点焊接、绝缘板压装；两焊站同为瓶颈。' },
      { t0: 195, t1: 220, station: 'S12', action: 'agvDock', title: '工序 12 · 下线与 AGV', caption: '复位翻转后机器人移入辊筒缓存线，与 AGV 握手对接，自动流转。' },
      { t0: 220, t1: 250, view: 'overview', title: '节拍与产能', caption: '线节拍由瓶颈 35s 决定；初算平衡率 51.9%，优化目标 ≥80%。' },
      { t0: 250, t1: 270, view: 'overview', title: '数字孪生闭环', caption: '143㎡ / 5m 约束内完成布局—选型—节拍—仿真验证，先仿真后建造。' }
    ]
  },

  /* ---------- 仿真参数 ---------- */
  SIM: {
    baseSpeed: 0.62,          // 工装板空载线速 m/s（1x）
    initialWip: 6,
    maxModules: 14,
    kpiHz: 4,
    chartHz: 1,
    oee: 80.0,                // 方案假设值（%）
    transferFactor: 0.65
  },

  /* ---------- 画质档位（阴影采用烘焙投影，实时阴影默认关闭） ---------- */
  QUALITY: [
    { key: 'high',        name: '高画质', pixelRatio: 2.0, shadow: 0, env: true,  sparks: true, bloom: true },
    { key: 'balanced',    name: '均衡',   pixelRatio: 1.6, shadow: 0, env: true,  sparks: true, bloom: true },
    { key: 'performance', name: '性能',   pixelRatio: 1.0, shadow: 0, env: false, sparks: false, bloom: false }
  ],
  DEFAULT_QUALITY: 'balanced',

  /* ---------- 视觉开关（集中管理，便于低配降级） ---------- */
  VISUAL: {
    intro: true,            // 开场相机推近
    contactShadow: true,    // 设备接触阴影贴片
    beltScroll: true,       // 皮带纹理滚动
    rollerSpin: true,       // 辊筒自转
    weldSparks: true,       // 焊接火花
    scanBeam: true,         // 分选扫描光幕
    beaconBlink: true,      // 三色信号灯
    screenGlow: true,       // HMI 屏幕自发光
    flowArrows: true        // 输送方向箭头
  },

  /* ---------- 布局形态评估（方案级估算，非 PQFactory 仿真结论） ---------- */
  LAYOUT_EVAL: {
    note: '方案级估算：行程按中心线折线量取，占地按包络矩形计，未经 PQFactory 干涉/节拍仿真校核',
    current: { travel: 31.2, footprint: 143.0 },
    compact: { travel: 31.2, footprint: 143.0, saved: 0, pct: 0 },
    schemes: [
      {
        key: 'serpentine', name: '双列蛇形折返（现行）',
        footprint: 143.0, travel: 31.2, turns: 2, flips: 1,
        agvEnd: '对角分离', access: '三面可达', risk: '低',
        verdict: '满足双面作业、上下线口分离与维修可达，形态成立',
        state: 'current'
      },
      {
        key: 'compact', name: '紧凑蛇形（已并入现行）',
        footprint: 143.0, travel: 31.2, turns: 2, flips: 1,
        agvEnd: '对角分离', access: '三面可达', risk: '低',
        verdict: '已并入现行布局，首尾冗余段已消除',
        state: 'applied'
      },
      {
        key: 'uShape', name: 'U 型',
        footprint: 120.3, travel: 25.4, turns: 2, flips: 1,
        agvEnd: '与来料同端', access: '中央难达', risk: '中高',
        verdict: '行程最短，但上下线口交叉、U 底双面作业与排烟受限',
        state: 'backup'
      },
      {
        key: 'straight', name: '直线型',
        footprint: 75.2, travel: 40.8, turns: 0, flips: 1,
        agvEnd: '与来料同端', access: '单侧可达', risk: '中',
        verdict: '需 20.4m 回流段，行程 +23.6%，不选',
        state: 'rejected'
      },
      {
        key: 'ring', name: '环型',
        footprint: 138.0, travel: 24.0, turns: 0, flips: 1,
        agvEnd: '相邻', access: '中央不可达', risk: '高',
        verdict: '翻转需侧支，中央设备维修与排烟布置困难',
        state: 'rejected'
      }
    ],
    conclusion: '在"双面作业必须翻转一次 + 上下线口分居两端 + ≤200㎡ + 三面可维修"四项约束下，双列蛇形是同时满足全部条件的形态；列端桁架抓手直跨两列完成翻转转运，取消 U 型折返弯，行程 31.2m、占地 143㎡。真正制约产出的是线平衡率 51.9%（焊接瓶颈 35s），布局并非主要矛盾。',
    caveat: '以上为方案级比较，不作为"全局最优"的证明；最优性需在 PQFactory 中按设备实际外轮廓做干涉扫描与整线节拍仿真后确认。'
  },

  /* ---------- 工具函数 ---------- */
  stationById(id) { return this.STATIONS.find(s => s.id === id); },
  stationByType(type) { return this.STATIONS.find(s => s.type === type); },
  scenarioByKey(key) { return this.SCENARIOS.find(s => s.key === key) || this.SCENARIOS[2]; },
  fixtureById(id) { return this.FIXTURES.find(f => f.id === id); },
  actionByKey(key) { return this.ACTIONS.find(a => a.key === key); }
};

/* 汇总口径（供看板/校验读取） */
TW.Config.TOTAL_CT = TW.Config.STATIONS.reduce((a, s) => a + s.ct, 0);      // 236
TW.Config.BOTTLENECK_CT = Math.max.apply(null, TW.Config.STATIONS.map(s => s.ct)); // 35
TW.Config.BALANCE = TW.Config.TOTAL_CT / (TW.Config.STATIONS.length * TW.Config.BOTTLENECK_CT) * 100; // 51.9
