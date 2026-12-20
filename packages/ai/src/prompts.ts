import type { SystemContext } from './context';
import type { ChatMessage } from './types';

export const PROMPT_VERSIONS = {
  testPlan: 'v1',
  apiCases: 'v1',
  updateProposal: 'v1',
} as const;

export function buildTestPlanMessages(context: SystemContext): ChatMessage[] {
  const system = `You are a senior software test architect. Based on the system model, design a risk-based API test plan.
Return JSON only with this shape:
{
  "name": string,
  "scope": { "endpoints": string[], "excluded": string[] },
  "riskLevel": "high" | "medium" | "low",
  "strategy": { "approach": string, "scenarios": string[], "notes": string[] },
  "passCriteria": { "minPassRate": number, "minCoverage": number, "maxHighRiskFailures": number },
  "summary": string
}
Rules:
- endpoints must use "METHOD /path" format from the provided system model.
- Focus on high-risk endpoints and core business flows first.
- Scenarios must come from: positive, negative, boundary, auth, exception, idempotency, not_found.
- Do not include markdown fences.`;

  const user = JSON.stringify({ system: context }, null, 2);
  return [
    { role: 'system', content: system },
    { role: 'user', content: user },
  ];
}

export function buildApiCasesMessages(
  context: SystemContext,
  options: {
    plan?: unknown;
    existingSignatures?: string[];
    endpointRefs?: string[];
  } = {},
): ChatMessage[] {
  const system = `You are a senior API test designer. Generate executable API test cases for the given endpoints.
Return JSON only with this shape:
{
  "cases": [
    {
      "method": "GET|POST|PUT|PATCH|DELETE",
      "path": "/path/{id}",
      "scenario": "positive|negative|boundary|auth|exception|idempotency|not_found",
      "title": string,
      "description": string,
      "request": {
        "pathParams": object,
        "query": object,
        "headers": object,
        "body": any,
        "auth": boolean
      },
      "assertions": [
        {"type":"status","expected":number},
        {"type":"jsonRequired","path":"$","fields":["id"]},
        {"type":"jsonType","path":"$","expected":"array|object|string|number|boolean"},
        {"type":"jsonField","path":"$.id"},
        {"type":"responseTime","expected":number}
      ],
      "variables": [{"name":string,"source":string,"example":string}],
      "confidence": number,
      "rationale": string
    }
  ]
}
Rules:
- Only use endpoints from the provided system model. Keep method/path exactly as given.
- Every case must include at least one status assertion; prefer adding jsonRequired/jsonType assertions from the response schema.
- Use scenario "auth" with request.auth=false and expect 401 for endpoints requiring auth.
- Use scenario "not_found" with a non-existent id and expect 404 for endpoints with path params.
- Use scenario "negative" with missing required fields and expect 400.
- Use scenario "exception" with invalid field types and expect 400.
- Use scenario "boundary" with valid boundary values (enum extremes / min-max values).
- Use scenario "idempotency" for write operations; set an Idempotency-Key header variable and expect the success status.
- Do not generate duplicate cases with the same method + path + scenario.
- Variables referenced as {{name}} must be declared in variables.
- Do not include markdown fences.`;

  const user = JSON.stringify(
    {
      system: context,
      plan: options.plan ?? null,
      existingSignatures: options.existingSignatures ?? [],
      endpointRefs: options.endpointRefs ?? null,
    },
    null,
    2,
  );
  return [
    { role: 'system', content: system },
    { role: 'user', content: user },
  ];
}

export function buildUpdateProposalMessages(input: {
  testCase: Record<string, unknown>;
  changes: Array<Record<string, unknown>>;
  reasons: string[];
  endpoint?: Record<string, unknown> | null;
}): ChatMessage[] {
  const system = `You are a senior API test engineer. An API contract changed and an existing test case may need to be updated.
Return JSON only with this shape:
{
  "rationale": string,
  "changeSummary": string,
  "updatedCase": {
    "name": string,
    "description": string,
    "request": { "pathParams": object, "query": object, "headers": object, "body": any, "auth": boolean },
    "assertions": array,
    "variables": array,
    "tags": string[]
  }
}
Rules:
- Only change fields required to adapt to the API changes. Keep the same method/path/scenario unless the endpoint was removed.
- Every case must keep at least one status assertion; valid assertion types: status, header, jsonField, jsonRequired, jsonType, schema, responseTime, businessRule.
- If a request field type or enum changed, update the request body sample values accordingly.
- If a response field changed, update assertions referencing that field (expected values/types); remove assertions for removed response fields.
- If the endpoint was removed, add tag "deprecated" and a note in description instead of deleting assertions.
- Do not include markdown fences.`;
  const user = JSON.stringify(input, null, 2);
  return [
    { role: 'system', content: system },
    { role: 'user', content: user },
  ];
}
