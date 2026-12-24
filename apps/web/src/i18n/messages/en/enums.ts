export const enEnums: Record<string, string> = {
  // Scenario types
  正向: 'Positive',
  负向: 'Negative',
  边界: 'Boundary',
  异常: 'Exception',
  幂等: 'Idempotency',
  资源不存在: 'Not Found',
  登录流程: 'Login flow',
  '核心 CRUD': 'Core CRUD',
  关键路径: 'Critical path',
  冒烟: 'Smoke',
  '正常有效的请求，验证成功路径与响应结构':
    'Valid requests verifying the happy path and response structure',
  '缺少必填参数或非法输入，验证错误处理':
    'Missing required fields or invalid input verifying error handling',
  '枚举极值、最小/最大值与边界长度': 'Enum extremes, min/max values and boundary lengths',
  '未携带鉴权信息或凭证无效，验证鉴权拦截':
    'Missing or invalid credentials verifying authentication enforcement',
  '字段类型错误或异常输入，验证异常处理':
    'Invalid field types or malformed input verifying exception handling',
  '写操作携带幂等键重复提交，验证结果一致':
    'Repeated write requests with an idempotency key verifying consistent results',
  '访问不存在的资源或路径参数，验证 404 处理':
    'Non-existent resources or path parameters verifying 404 handling',
  登录与认证流程验证: 'Login and authentication flow verification',
  核心增删改查流程验证: 'Core create/read/update/delete flow verification',
  关键业务路径端到端验证: 'End-to-end verification of critical business paths',
  快速冒烟验证主要流程可用性: 'Quick smoke verification of main flows',

  // Risk levels
  高风险: 'High risk',
  中风险: 'Medium risk',
  低风险: 'Low risk',
  '核心或高风险接口，需要优先覆盖': 'Core or high-risk endpoints requiring priority coverage',
  '一般业务接口，按计划覆盖': 'General business endpoints covered as planned',
  '低影响或辅助接口，可降低优先级': 'Low-impact or auxiliary endpoints with lower priority',

  // Statuses and result types
  跳过: 'Skipped',
  手工执行: 'Manual',
  套件触发: 'Suite triggered',
  计划触发: 'Plan triggered',
  重试: 'Retry',
  缺陷回归: 'Defect regression',
  已新增: 'Added',
  已移除: 'Removed',
  已修改: 'Modified',

  // Assertion types
  状态码: 'Status code',
  响应头: 'Response header',
  'JSON 字段': 'JSON field',
  必填字段: 'Required fields',
  字段类型: 'Field type',
  'Schema 校验': 'Schema validation',
  响应时间: 'Response time',
  业务规则: 'Business rule',
  '校验响应 HTTP 状态码': 'Validate the HTTP response status code',
  校验响应头字段: 'Validate response header fields',
  '校验 JSON 指定路径的字段值': 'Validate the value at a JSON path',
  '校验 JSON 对象包含全部必填字段': 'Validate that a JSON object contains all required fields',
  '校验 JSON 字段的数据类型': 'Validate the data type of a JSON field',
  '按 JSON Schema 校验响应体': 'Validate the response body against a JSON Schema',
  校验响应耗时不超过阈值: 'Validate that the response time stays within the threshold',
  在受限沙箱中执行布尔表达式: 'Evaluate a boolean expression in a restricted sandbox',

  // Perf scenario source
  'AI 生成': 'AI generated',
  内置模板: 'Built-in template',

  // Custom legacy values
  '{value}（自定义）': '{value} (Custom)',
  '历史数据中的自定义取值，保存时会保留':
    'Custom value from legacy data; it will be preserved when saving',
};
