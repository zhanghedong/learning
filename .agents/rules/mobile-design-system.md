# Review Mobile 视觉与交互动效规范（项目规则）

适用于 `mobile/`（iOS / iPadOS / Android 手机 / Android 平板）所有页面与组件开发、改版与审查。

## 1. 品牌色彩与表面层次（Warm Paper × Deep Forest Jade）
- **唯一真理来源**：所有颜色、圆角、间距必须从 `mobile/src/theme/tokens.ts` 读取，禁止硬编码色值。
- **核心色系**：
  - 画布背景：暖纸色 `#F6F3EC`（深色 `#14171A`）
  - 卡片表面：纯白 `#FFFFFF`（深色 `#1E2227`）
  - 品牌主色：深翠绿 `#2B6149`（深色 `#52B788`），与 App Logo 保持绝对一致
  - 激励点缀：暖琥珀 `#C97F22`（深色 `#E8A54B`），仅用于积分与周坚持奖励
- **单一层次声明（禁止幽灵边框）**：卡片表面统一使用「纯白底 + 柔和环境投影（`shadowOpacity: 0.055, shadowRadius: 20, offsetY: 8`）+ **无 1px 灰框**」，禁止在有阴影的卡片上再叠加 1px 边框；禁止在圆角卡片单侧加彩色竖条。

## 2. 图标与材质规范
- **矢量图标系统**：所有 UI 图标必须通过 `mobile/src/components/FlatIcon.tsx`（底层 `lucide-react-native` + `react-native-svg`，统一 `strokeWidth: 1.9`）渲染，严禁使用 Emoji 或手拼 `<View>` 几何线框。
- **Liquid Glass 悬浮导航**：`FloatingNav.tsx` 使用原生 `expo-blur` `BlurView` + `StyleSheet.hairlineWidth` 内高光亮边（Specular Rim）+ 外层柔影；文案保持 2 字精简（`今日 | 教材 | 积分`）。
- **贴底无截断滚动**：主容器 `<SafeAreaView edges={['top', 'left', 'right']}>` 不裁剪底部安全区，让内容平滑滚过底部 Liquid Glass 胶囊至屏幕最下缘，胶囊通过 `useSafeAreaInsets().bottom` 贴近 Home Indicator 悬浮。

## 3. 信息克制与排版规则
- **拒绝「胶囊汤」与「说明书文案」**：禁止在主标题上方堆叠 eyebrow 彩色标签；禁止把 PRD 规则说明长段贴在首页主界面；配置类入口收进顶栏右上角图标按钮（如 `SlidersHorizontal`、`Moon/Sun`、`User`）。
- **清晰按钮主次**：每屏主操作使用高对比实心深翠绿 `#2B6149` + 白色文字，次操作使用无边框柔和浅底；**不可点击的状态提示禁止做成带边框的全宽假按钮**。
- **数据对齐与防裁切**：数字统一启用 `fontVariant: ['tabular-nums']`；列表行左侧文本容器必须加 `flex: 1, minWidth: 0` 与右侧按钮留足 `gap: 14`，防止窄屏裁切。

## 4. 跨平台 UI 线程动效与触感反馈（`animate-expo` 标准）
- **UI 线程优先**：所有交互动效必须使用 **Reanimated 4**（`useSharedValue` + `useAnimatedStyle`，使用 `.get()` / `.set()`），禁止用 JS 线程核心 `Animated` 驱动手势或高频反馈，并强制传入 `reduceMotion: ReduceMotion.System`。
- **标准缓动与时长**：UI 状态过渡统一使用强缓出 `Easing.bezier(0.23, 1, 0.32, 1)`，按压反馈 `100–140ms`，内容浮现 `180–220ms`，弹簧仅用于有物理惯性的滑块/回弹（`dampingRatio: 0.88–0.92`）。
- **全按钮物理按压**：所有交互按钮统一使用 `mobile/src/components/TactilePressable.tsx`（按下缩至 `0.97`、含 `pressRetentionOffset`）。
- **学习闪卡零跳动**：翻面时正面区域元素**严禁条件卸载**导致垂直跳动（改用 `opacity` 淡出）；翻面配轻缩放回弹（`1 → 0.985 → 1`）与答案柔和上浮；英语卡翻面自动发音，点击英文所在整块区域即可重听并触发无底色弹跳 + 色彩高亮。
- **跨平台语义触感**：统一通过 `mobile/src/utils/haptics.ts` 调用 `expo-haptics`（Tab 切换/点读 `selection`，翻卡/模糊/记得 `light`，忘了 `medium`，完成整轮 `success`），在无震动马达的 iPad 或关闭震动的 Android 平板上静默降级。
- **同级 Tab 不横滑**：切换底部/左侧同级 Tab 时主内容区直接切换（`animation: 'none'`），仅悬浮胶囊内的滑块做 UI 线程弹簧滑动。
- **120fps ProMotion**：保持 `app.json` 中 `CADisableMinimumFrameDurationOnPhone: true`。
