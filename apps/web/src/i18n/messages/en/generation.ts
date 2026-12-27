export const enGeneration: Record<string, string> = {
  // Task titles and steps
  'AI 修改测试计划': 'AI modify test plan',
  按测试计划生成测试用例: 'Generate test cases for test plan',
  读取系统模型: 'Load system model',
  生成测试计划方案: 'Generate test plan',
  保存测试计划: 'Save test plan',
  修订测试计划: 'Revise test plan',
  保存修订: 'Save revision',
  校验与沙箱验证: 'Validate candidates and sandbox verification',
  保存用例: 'Save test cases',
  加载测试用例: 'Load test cases',
  保存测试套件: 'Save test suites',
  读取接口与测试用例: 'Load endpoints and test cases',
  保存测试数据: 'Save test data',
  读取项目上下文: 'Load project context',
  分析并生成业务流: 'Analyze and generate business flows',
  保存业务流: 'Save business flows',
  读取源码上下文: 'Load source context',
  补全接口模型: 'Complete API model',
  保存模型版本: 'Save model version',

  // Stage descriptions
  '在「{step}」阶段失败': 'Failed at stage "{step}"',
  '正在生成接口用例（{done}/{total} 个接口）':
    'Generating API test cases ({done}/{total} endpoints)',
  正在读取系统模型: 'Loading system model',
  正在读取源码上下文: 'Loading source context',
  正在加载测试用例: 'Loading test cases',
  正在根据修改意见修订测试计划: 'Revising test plan based on instructions',
  正在根据系统模型生成测试计划: 'Generating test plan from system model',
  正在保存测试计划: 'Saving test plan',
  正在保存计划修订: 'Saving test plan revision',
  正在生成接口用例: 'Generating API test cases',
  正在校验生成的用例质量: 'Validating generated test cases',
  正在沙箱中试运行用例: 'Running generated test cases in sandbox',
  正在保存用例: 'Saving test cases',
  正在分析并生成业务流: 'Analyzing and generating business flows',
  正在保存业务流: 'Saving business flows',
  正在结合源码补全接口模型: 'Completing API model with source context',
  正在保存接口模型: 'Saving API model',
  正在生成测试套件: 'Generating test suites',
  正在保存测试套件: 'Saving test suites',
  正在生成测试数据: 'Generating test data',
  正在保存测试数据: 'Saving test data',
  '正在执行...': 'Running...',

  // Progress panel copy
  '生成在后台进行中，可继续处理当前页面其他操作，完成后数据会自动刷新。':
    'Generation is running in the background. You can keep working on this page; data refreshes automatically when finished.',
  '任务已取消，可点击「重试任务」重新执行。':
    'The task was cancelled. Click "Retry task" to run it again.',
  '确定取消当前生成任务？': 'Cancel the current generation task?',
  继续等待: 'Keep waiting',
  查看任务: 'View tasks',
  '隐藏进度（任务会继续在后台执行）': 'Hide progress (the task keeps running in the background)',
  '已用时 {duration}': 'Elapsed {duration}',
  '耗时 {duration}': 'Took {duration}',
  '不到 1 秒': 'Less than 1s',
  '{seconds} 秒': '{seconds}s',
  '{minutes} 分 {seconds} 秒': '{minutes}m {seconds}s',
  '生成任务已创建，进度将在当前页面实时展示':
    'Generation task created. Progress is shown live on this page.',
  按测试计划补齐测试用例: 'Generate missing test cases for test plan',
  'AI 补齐缺失场景（{count}）': 'Fill missing scenarios with AI ({count})',
  所有场景已覆盖: 'All scenarios covered',
  '正在生成接口用例（{done}/{total} 个场景）':
    'Generating API test cases ({done}/{total} scenarios)',
  正在补齐缺失或未通过校验的场景: 'Regenerating missing or invalid scenarios',
  '已确认覆盖 {endpointApproved}/{endpointTotal} 接口 · 场景 {approvedCells}/{targetCells} · 草稿 {draftCells} · 建议复核 {reviewCells} · 待补齐 {gapCells}':
    'Confirmed coverage {endpointApproved}/{endpointTotal} endpoints · scenarios {approvedCells}/{targetCells} · drafts {draftCells} · review {reviewCells} · gaps {gapCells}',
  '覆盖 {endpointCovered}/{endpointTotal} 接口 · 场景 {coveredCells}/{targetCells} · 建议复核 {needsReview} · 待补齐 {gapCells}':
    'Endpoints {endpointCovered}/{endpointTotal} · Scenarios {coveredCells}/{targetCells} · Review {needsReview} · Gaps {gapCells}',
  '覆盖 {endpointCovered}/{endpointTotal} 接口 · 生成 {generated} · 建议复核 {needsReview}':
    'Endpoints {endpointCovered}/{endpointTotal} · Generated {generated} · Review {needsReview}',
  '生成 {generated} / 采纳 {saved} / 建议复核 {needsReview} / 拒绝 {rejected}':
    'Generated {generated} / Saved {saved} / Review {needsReview} / Rejected {rejected}',
};
