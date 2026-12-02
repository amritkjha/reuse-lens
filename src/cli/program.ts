import { Command } from 'commander'
import { auditCommand } from './commands/audit.js'
import { guardCommand } from './commands/guard.js'
import { inventoryCommand } from './commands/inventory.js'
import { searchCommand } from './commands/search.js'

export const VERSION = '0.2.2'

/** Builds the CLI. Kept separate from bin.ts so tests can inspect it without running it. */
export function createProgram(): Command {
  const program = new Command()
    .name('reuse-lens')
    .description(
      'Find components, hooks, utilities, fetch calls and types that new code rebuilds instead of reusing',
    )
    .version(VERSION)

  program
    .command('inventory')
    .description('index what the repo already has and write it to .reuse-lens/')
    .argument('[path]', 'repository root', '.')
    .option('--json', 'print the inventory as JSON to stdout')
    .option('--no-write', 'do not write inventory.json and inventory.md')
    .option('--top <n>', 'how many of the most-used items to list', '5')
    .option('--exclude <patterns...>', 'extra ignore patterns (gitignore syntax)')
    .option(
      '--cache-dir <dir>',
      'where to keep the cache and inventory (default: <path>/.reuse-lens)',
    )
    .option('--no-cache', 'ignore the cache and do not write one')
    .option('--verbose', 'list unresolved imports and skipped files')
    .action(inventoryCommand)

  program
    .command('search')
    .description('look up existing components, hooks and utilities by keyword')
    .argument('<query>', 'what to look for, e.g. "date format"')
    .option('--path <path>', 'repository root', '.')
    .option('--kind <kind>', 'only component, hook or utility')
    .option('--limit <n>', 'maximum results', '10')
    .option('--all', 'include items that are not exported')
    .option('--json', 'print results as JSON')
    .option('--exclude <patterns...>', 'extra ignore patterns (gitignore syntax)')
    .option('--cache-dir <dir>', 'where to keep the cache (default: <path>/.reuse-lens)')
    .option('--no-cache', 'ignore the cache and do not write one')
    .action(searchCommand)

  program
    .command('guard')
    .description('check new or changed code for rebuilds of existing pieces')
    .argument('[files...]', 'files to check in full; defaults to uncommitted changes')
    .option('--path <path>', 'repository root', '.')
    .option('--base <ref>', 'check changes since the merge base with this git ref')
    .option('--staged', 'check staged changes only')
    .option('--all', 'check every item in the repo')
    .option('--format <format>', 'output format: text, json, github', 'text')
    .option(
      '--fail-on <tier>',
      'lowest tier that fails: definite, likely, never (default: definite)',
    )
    .option('--no-baseline', 'ignore the baseline file')
    .option('--update-baseline', 'record every current duplicate in the baseline file and exit')
    .option('--verbose', 'also show allowed and dismissed findings')
    .option(
      '--judge',
      'ask the AI judge about likely findings (see judge in reuse-lens.config.json)',
    )
    .option('--no-judge', 'do not use the AI judge, even if the config turns it on')
    .option('--judge-dry-run', 'print what the judge would be sent, and send nothing')
    .option('--exclude <patterns...>', 'extra ignore patterns (gitignore syntax)')
    .option('--cache-dir <dir>', 'where to keep the cache (default: <path>/.reuse-lens)')
    .option('--no-cache', 'ignore the cache and do not write one')
    .action(guardCommand)

  program
    .command('audit')
    .description('scan the whole repo for existing near-duplicates and report a reuse score')
    .argument('[path]', 'repository root', '.')
    .option('--format <format>', 'report format: text, markdown, html, json', 'text')
    .option('--out <file>', 'write the report to a file')
    .option('--top <n>', 'how many clusters to list (default: 10 for text, 20 for reports)')
    .option('--kind <kind>', 'only component, hook, utility or type')
    .option('--min-score <n>', 'exit with 1 when the reuse score is below this')
    .option('--judge', 'ask the AI judge about likely members of the listed clusters')
    .option('--no-judge', 'do not use the AI judge, even if the config turns it on')
    .option('--judge-dry-run', 'print what the judge would be sent, and send nothing')
    .option('--exclude <patterns...>', 'extra ignore patterns (gitignore syntax)')
    .option('--cache-dir <dir>', 'where to keep the cache (default: <path>/.reuse-lens)')
    .option('--no-cache', 'ignore the cache and do not write one')
    .action(auditCommand)

  return program
}
