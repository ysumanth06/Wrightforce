import * as dotenv from 'dotenv';
import * as path from 'path';
dotenv.config({ path: path.resolve(__dirname, '..', '.env') });

import { getAdminConnection } from '../utils/auth';

interface ExploreOptions {
  object: string;
}

function parseArgs(): ExploreOptions {
  const args = process.argv.slice(2);
  const options: ExploreOptions = {
    object: 'Account',
  };

  for (let i = 0; i < args.length; i++) {
    switch (args[i]) {
      case '--object':
        options.object = args[++i] || 'Account';
        break;
    }
  }

  return options;
}

async function main(): Promise<void> {
  const options = parseArgs();

  console.log('╔══════════════════════════════════════════════════╗');
  console.log('║   Proof - Metadata Explorer                      ║');
  console.log('╚══════════════════════════════════════════════════╝');
  console.log(`\nObject: ${options.object}\n`);

  try {
    const conn = await getAdminConnection();

    // Query field metadata
    console.log('Querying field definitions...\n');
    const query = `
      SELECT QualifiedApiName, Label, DataType, Length
      FROM FieldDefinition 
      WHERE EntityDefinition.QualifiedApiName = '${options.object}'
      ORDER BY QualifiedApiName
    `;

    const result = await conn.tooling.query<any>(query);

    if (result.records.length === 0) {
      console.log(`❌ No fields found for ${options.object}`);
      return;
    }

    console.log(`--- FIELDS (${result.records.length} total) ---\n`);

    for (const field of result.records) {
      console.log(`📋 ${field.Label || field.QualifiedApiName}`);
      console.log(`   API Name: ${field.QualifiedApiName}`);
      console.log(`   Type: ${field.DataType}${field.Length ? ` (${field.Length} chars)` : ''}`);
      console.log('');
    }

    // Query Record Types
    console.log('\n--- RECORD TYPES ---\n');
    const rtQuery = `
      SELECT Id, DeveloperName, Name, IsActive, Description
      FROM RecordType
      WHERE SobjectType = '${options.object}'
      ORDER BY Name
    `;

    const rtResult = await conn.query<any>(rtQuery);
    if (rtResult.records.length === 0) {
      console.log('(No custom record types)');
    } else {
      for (const rt of rtResult.records) {
        console.log(`✅ ${rt.Name} (${rt.DeveloperName})`);
        if (rt.Description) console.log(`   ${rt.Description}`);
      }
    }

    // Query Picklist fields
    console.log('\n--- PICKLIST FIELDS ---\n');
    const pkQuery = `
      SELECT QualifiedApiName, Label, DataType
      FROM FieldDefinition
      WHERE EntityDefinition.QualifiedApiName = '${options.object}'
      AND (DataType = 'Picklist' OR DataType = 'MultiPicklist')
      ORDER BY Label
    `;

    const pkResult = await conn.tooling.query<any>(pkQuery);
    if (pkResult.records.length === 0) {
      console.log('(No picklist fields)');
    } else {
      for (const pk of pkResult.records) {
        console.log(`🎯 ${pk.Label} (${pk.QualifiedApiName})`);
        console.log(`   Type: ${pk.DataType}`);
      }
    }

    console.log('\n✅ Metadata exploration complete.');
  } catch (err: any) {
    console.error('❌ Explore failed:', err.message);
    process.exit(1);
  }
}

main().catch((err) => {
  console.error('Fatal error:', err);
  process.exit(1);
});
