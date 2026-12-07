const { execSync } = require('child_process');
const fs = require('fs');
try {
  const sha = execSync('git rev-parse HEAD').toString().trim();
  fs.writeFileSync('src/version.ts', `export const COMMIT_SHA = '${sha}';\n`);
  console.log(`✅ Version set to ${sha}`);
} catch (e) {
  console.error('❌ Failed to get Git SHA:', e.message);
  process.exit(1);
}
