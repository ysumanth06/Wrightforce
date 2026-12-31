import * as fs from 'fs';
import * as path from 'path';
import type { OrgMetadata, FlowInfo } from '../utils/metadata-scanner';
import type { GeneratorContext } from '../utils/generator-context';
import { anyPersonaHasNamespaceLicense, namespaceFromApiName } from '../utils/package-license-gating';
import { getQaDefaultObjects } from '../utils/qa-config';

const GENERATED_DIR = path.resolve(__dirname, '..', 'tests', 'generated');

export type GenerateFlowSkeletonsOptions = { flowApiName?: string; ctx?: GeneratorContext };

interface FlowScreen {
  name: string;
  label: string;
  fields: FlowScreenField[];
}

interface FlowScreenField {
  name: string;
  label: string;
  fieldType: string;
  isRequired: boolean;
  defaultValue?: string;
}

export function generateFlowSkeletons(
  metadata: OrgMetadata,
  flowApiNameOrOpts?: string | GenerateFlowSkeletonsOptions,
): string[] {
  const opts: GenerateFlowSkeletonsOptions =
    typeof flowApiNameOrOpts === 'string' ? { flowApiName: flowApiNameOrOpts } : flowApiNameOrOpts ?? {};
  const flowApiName = opts.flowApiName;
  const ctx = opts.ctx;

  const files: string[] = [];
  const screenFlows = metadata.flows.filter(
    (f) => f.ProcessType === 'Flow' || f.ProcessType === 'Screen'
  );

  const targetFlows = flowApiName
    ? screenFlows.filter((f) => f.ApiName === flowApiName)
    : screenFlows;

  if (targetFlows.length === 0) {
    console.log('  No Screen Flows found to generate skeletons for.');
    return files;
  }

  for (const flow of targetFlows) {
    const lines = generateFlowSkeleton(flow, ctx);

    const filename = `flow-${flow.ApiName}.spec.ts`;
    const filepath = path.join(GENERATED_DIR, filename);

    if (!fs.existsSync(GENERATED_DIR)) {
      fs.mkdirSync(GENERATED_DIR, { recursive: true });
    }

    fs.writeFileSync(filepath, lines);
    files.push(filepath);
    console.log(`  Generated: ${filename} (flow: ${flow.Label})`);
  }

  updateFlowRegistry(metadata.flows);
  return files;
}

function generateFlowSkeleton(flow: FlowInfo, ctx?: GeneratorContext): string {
  const lines: string[] = [];
  const installedNamespaces = ctx?.registry.namespaces ?? [];
  const fns = namespaceFromApiName(flow.ApiName, installedNamespaces);
  const skipFlow =
    Boolean(ctx && fns && !anyPersonaHasNamespaceLicense(ctx.licensedByProfile, flow.ApiName, installedNamespaces));

  lines.push(`import { test, expect } from '../../fixtures/sf-fixtures';`);
  lines.push(`import { ScreenFlow } from '../../page-objects/ScreenFlow';`);
  lines.push(``);
  lines.push(`// AUTO-GENERATED SKELETON - Fill in TODO values with actual test data`);
  lines.push(`// Flow: ${flow.Label} (${flow.ApiName})`);
  lines.push(`// Type: ${flow.ProcessType}`);
  if (flow.Description) {
    lines.push(`// Description: ${flow.Description}`);
  }
  lines.push(`// Generated on: ${new Date().toISOString().split('T')[0]}`);
  lines.push(``);
  lines.push(`test.describe('Screen Flow: ${flow.Label}', () => {`);
  if (skipFlow && fns) {
    lines.push(`  test.beforeEach(({ }, testInfo) => {`);
    lines.push(
      `    testInfo.skip(true, 'No UserPackageLicense for managed package namespace ${fns}');`,
    );
    lines.push(`  });`);
    lines.push(``);
  }
  lines.push(`  let screenFlow: ScreenFlow;`);
  lines.push(``);
  lines.push(`  test.beforeEach(async ({ sfPage }) => {`);
  lines.push(`    await sfPage.launchFlow('${flow.ApiName}');`);
  lines.push(`    screenFlow = new ScreenFlow(sfPage.page);`);
  lines.push(`  });`);
  lines.push(``);

  lines.push(`  test('Happy path - complete flow successfully', async ({ sfPage }) => {`);
  lines.push(`    // TODO: Use 'npm run explore:flow -- --flow ${flow.ApiName}' to discover screens and fields`);
  lines.push(`    // Then fill in the steps below`);
  lines.push(``);
  lines.push(`    // Screen 1`);
  lines.push(`    // const title1 = await screenFlow.getCurrentScreenTitle();`);
  lines.push(`    // await screenFlow.fillInput('TODO_FIELD_LABEL', 'TODO_VALUE');`);
  lines.push(`    // await screenFlow.selectOption('TODO_PICKLIST', 'TODO_VALUE');`);
  lines.push(`    // await sfPage.screenshot('${flow.ApiName}_screen_1');`);
  lines.push(`    // await screenFlow.clickNext();`);
  lines.push(``);
  lines.push(`    // Screen 2 (add more screens as needed)`);
  lines.push(`    // await screenFlow.fillInput('TODO_FIELD_LABEL', 'TODO_VALUE');`);
  lines.push(`    // await sfPage.screenshot('${flow.ApiName}_screen_2');`);
  lines.push(`    // await screenFlow.clickNext();`);
  lines.push(``);
  lines.push(`    // Final screen`);
  lines.push(`    // await screenFlow.clickFinish();`);
  lines.push(`    // await sfPage.screenshot('${flow.ApiName}_complete');`);
  lines.push(`  });`);
  lines.push(``);

  lines.push(`  test('Validation - required fields enforcement', async ({ sfPage }) => {`);
  lines.push(`    // Leave required fields empty and try to advance`);
  lines.push(`    await screenFlow.clickNext();`);
  lines.push(`    const errors = await screenFlow.getErrorMessages();`);
  lines.push(`    expect(errors.length).toBeGreaterThan(0);`);
  lines.push(`    await sfPage.screenshot('${flow.ApiName}_validation_errors');`);
  lines.push(`  });`);
  lines.push(``);

  lines.push(`  test('Navigation - Previous button returns to prior screen', async ({ sfPage }) => {`);
  lines.push(`    // TODO: Fill screen 1 fields, go Next, then Previous`);
  lines.push(`    // Verify screen 1 values are preserved`);
  lines.push(`    // await screenFlow.fillInput('TODO_FIELD', 'TODO_VALUE');`);
  lines.push(`    // await screenFlow.clickNext();`);
  lines.push(`    // await screenFlow.clickPrevious();`);
  lines.push(`    // const title = await screenFlow.getCurrentScreenTitle();`);
  lines.push(`    // expect(title).toContain('TODO_SCREEN_1_TITLE');`);
  lines.push(`  });`);

  lines.push(`});`);

  return lines.join('\n');
}

function updateFlowRegistry(flows: FlowInfo[]): void {
  const registryPath = path.resolve(__dirname, '..', 'flow-registry.json');

  interface FlowRegistryEntry {
    apiName: string;
    label: string;
    processType: string;
    hasTest: boolean;
    lastScanned: string;
  }

  let existing: FlowRegistryEntry[] = [];
  if (fs.existsSync(registryPath)) {
    try {
      existing = JSON.parse(fs.readFileSync(registryPath, 'utf8'));
    } catch {
      existing = [];
    }
  }

  const registry: FlowRegistryEntry[] = flows.map((f) => {
    const prev = existing.find((e) => e.apiName === f.ApiName);
    const testFile = path.join(GENERATED_DIR, `flow-${f.ApiName}.spec.ts`);
    return {
      apiName: f.ApiName,
      label: f.Label,
      processType: f.ProcessType,
      hasTest: fs.existsSync(testFile) || (prev?.hasTest ?? false),
      lastScanned: new Date().toISOString(),
    };
  });

  fs.writeFileSync(registryPath, JSON.stringify(registry, null, 2));
}

if (require.main === module) {
  const args = process.argv.slice(2);
  let flowName: string | undefined;

  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--flow' && args[i + 1]) {
      flowName = args[i + 1];
    }
  }

  (async () => {
    const { scanOrgMetadata } = await import('../utils/metadata-scanner');
    const metadata = await scanOrgMetadata({
      objects: getQaDefaultObjects(),
    });

    const files = generateFlowSkeletons(metadata, { flowApiName: flowName });
    console.log(`\nGenerated ${files.length} flow skeleton(s).`);
  })();
}
