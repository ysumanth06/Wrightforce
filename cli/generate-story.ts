import * as fs from 'fs';
import * as path from 'path';
import { parseStoryFile } from '../generators/story-parser';
import { listRpiFeatures, readRpiFeature } from '../generators/rpi-reader';
import { emitStoryPlaywrightSpec, storyFromRpi } from '../generators/story-spec-generator';

export interface StoryCliArgs {
  file?: string;
  rpiFeature?: string;
  rpiList: boolean;
  root: string;
  sprint: string;
  out?: string;
  includeNonUi: boolean;
  dryRun: boolean;
  json: boolean;
}

export function parseStoryCliArgs(argv: readonly string[]): StoryCliArgs {
  const out: StoryCliArgs = {
    rpiList: false,
    root: process.cwd(),
    sprint: 'sprint-current',
    includeNonUi: false,
    dryRun: false,
    json: false,
  };

  for (let i = 0; i < argv.length; i++) {
    switch (argv[i]) {
      case '--file':
        out.file = argv[++i];
        break;
      case '--rpi-feature':
        out.rpiFeature = argv[++i];
        break;
      case '--rpi-list':
        out.rpiList = true;
        break;
      case '--root':
        out.root = argv[++i] || process.cwd();
        break;
      case '--sprint':
        out.sprint = argv[++i] || 'sprint-current';
        break;
      case '--out':
        out.out = argv[++i];
        break;
      case '--include-non-ui':
        out.includeNonUi = true;
        break;
      case '--dry-run':
        out.dryRun = true;
        break;
      case '--json':
        out.json = true;
        break;
    }
  }
  return out;
}

async function main(): Promise<void> {
  const args = parseStoryCliArgs(process.argv.slice(2));

  if (args.rpiList) {
    const features = listRpiFeatures(args.root);
    console.log(features.length > 0 ? features.join('\n') : 'No .flow/features/ entries found.');
    return;
  }

  let story;
  if (args.rpiFeature) {
    const rpi = readRpiFeature(args.root, args.rpiFeature);
    if (rpi.warnings.length > 0) {
      for (const w of rpi.warnings) console.warn(`⚠️  RPI warning: ${w}`);
    }
    story = storyFromRpi(rpi, args.includeNonUi);
  } else if (args.file) {
    story = parseStoryFile(path.resolve(args.file));
  } else {
    console.error('Usage: npm run qa:story -- --file <story.md> | --rpi-feature <slug> [--sprint sprint-25] [--dry-run]');
    process.exit(2);
  }

  const code = emitStoryPlaywrightSpec(story);
  const safeId = story.storyId.toLowerCase().replace(/[^a-z0-9_-]/g, '-');
  const rootDir = path.resolve(__dirname, '..');
  const outPath = args.out
    ? path.resolve(args.out)
    : path.resolve(rootDir, 'tests', 'custom', args.sprint, `${safeId}.spec.ts`);
  const relativeOutPath = path.relative(rootDir, outPath).replace(/\\/g, '/');

  if (!args.dryRun) {
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, code, 'utf8');
  }

  if (args.json) {
    console.log(
      JSON.stringify(
        {
          storyId: story.storyId,
          title: story.title,
          outPath,
          relativeOutPath,
          objects: story.objects.length > 0 ? story.objects : ['Account'],
          acCount: story.acceptanceCriteria.length,
          securityMatrixCount: story.securityMatrix.length,
          dryRun: args.dryRun,
        },
        null,
        2,
      ),
    );
    return;
  }

  console.log(`Story: ${story.storyId} — ${story.title}`);
  console.log(`ACs: ${story.acceptanceCriteria.length} | Security rows: ${story.securityMatrix.length} | Objects: ${story.objects.join(', ') || 'Account'}`);

  if (args.dryRun) {
    console.log(`\n[dry-run] Would write: ${outPath}\n`);
    console.log(code);
    return;
  }

  console.log(`✅ Generated native Playwright TS spec: ${outPath}`);
}

if (require.main === module) {
  main().catch((err) => {
    console.error('Story generation failed:', err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
