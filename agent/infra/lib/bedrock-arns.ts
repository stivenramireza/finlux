import * as cdk from 'aws-cdk-lib';
import { Construct } from 'constructs';

/**
 * The AWS Regions a US geographic inference profile (`us.` prefix) can route a
 * request to. A `bedrock:InvokeModel` call against such a profile touches the
 * underlying foundation model in ANY of these Regions, so the IAM policy must
 * allow the foundation-model ARN in each (AWS docs: cross-Region inference
 * needs both the inference-profile ARN and the foundation-model ARNs).
 */
const US_PROFILE_REGIONS = ['us-east-1', 'us-east-2', 'us-west-2'] as const;

/**
 * Builds the minimal set of resource ARNs a `bedrock:InvokeModel` statement
 * needs for `modelId`, handling the cross-Region inference-profile case.
 *
 * For a `us.`-prefixed inference profile this returns:
 *   - the inference-profile ARN in the invoking Region (has the account id), and
 *   - the foundation-model ARN (no account id) in each US destination Region,
 *     derived by stripping the `us.` prefix.
 *
 * For a plain (non-profile) model id it returns just the foundation-model ARN
 * in the stack Region. This keeps the permission scoped to exactly the model in
 * use — never `bedrock:*` and never a wildcard resource.
 */
export function bedrockInvokeResources(
  scope: Construct,
  modelId: string,
): string[] {
  const stack = cdk.Stack.of(scope);
  const { account, region } = stack;

  const isUsProfile = modelId.startsWith('us.');
  if (!isUsProfile) {
    // Plain on-demand model id → one foundation-model ARN in this Region.
    return [
      `arn:${stack.partition}:bedrock:${region}::foundation-model/${modelId}`,
    ];
  }

  // Cross-Region US profile. The base model id is the profile id without `us.`.
  const baseModelId = modelId.slice('us.'.length);
  const resources: string[] = [
    // The inference profile itself, in the invoking (source) Region.
    `arn:${stack.partition}:bedrock:${region}:${account}:inference-profile/${modelId}`,
  ];
  for (const r of US_PROFILE_REGIONS) {
    resources.push(
      `arn:${stack.partition}:bedrock:${r}::foundation-model/${baseModelId}`,
    );
  }
  return resources;
}
