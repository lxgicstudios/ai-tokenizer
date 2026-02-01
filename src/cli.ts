#!/usr/bin/env node

import { Command } from 'commander';
import chalk from 'chalk';
import * as fs from 'fs';
import {
  countTokens,
  countMessageTokens,
  truncateToTokens,
  chunkText,
  analyzeText,
  compareModels,
  getContextWindow,
  MODEL_CONTEXT_WINDOWS,
} from './index';

const program = new Command();

program
  .name('ai-tokenizer')
  .description('Token counting and management for LLMs. OpenAI, Anthropic, Llama support.')
  .version('1.0.0');

// Count command
program
  .command('count')
  .description('Count tokens in text or file')
  .argument('[text]', 'Text to count (or use --file)')
  .option('-f, --file <path>', 'Read text from file')
  .option('-m, --model <model>', 'Model to use for tokenization', 'gpt-4')
  .option('--messages', 'Treat input as JSON messages array')
  .action((text, options) => {
    let content = text;

    if (options.file) {
      if (!fs.existsSync(options.file)) {
        console.error(chalk.red(`File not found: ${options.file}`));
        process.exit(1);
      }
      content = fs.readFileSync(options.file, 'utf-8');
    }

    if (!content) {
      console.error(chalk.red('Please provide text or use --file'));
      process.exit(1);
    }

    if (options.messages) {
      try {
        const messages = JSON.parse(content);
        const tokens = countMessageTokens(messages, options.model);
        console.log(chalk.green(`Messages tokens: ${tokens.toLocaleString()}`));
      } catch {
        console.error(chalk.red('Invalid JSON for messages'));
        process.exit(1);
      }
    } else {
      const tokens = countTokens(content, options.model);
      console.log(chalk.green(`Tokens: ${tokens.toLocaleString()}`));
    }
  });

// Truncate command
program
  .command('truncate')
  .description('Truncate text to fit within token limit')
  .argument('<text>', 'Text to truncate')
  .requiredOption('-t, --tokens <number>', 'Maximum tokens', parseInt)
  .option('-m, --model <model>', 'Model to use', 'gpt-4')
  .option('-s, --strategy <strategy>', 'Truncation strategy (end|start|middle)', 'end')
  .option('-e, --ellipsis <text>', 'Ellipsis text', '...')
  .option('-o, --output <path>', 'Write to file instead of stdout')
  .action((text, options) => {
    const result = truncateToTokens(text, {
      maxTokens: options.tokens,
      model: options.model,
      strategy: options.strategy,
      ellipsis: options.ellipsis,
    });

    if (options.output) {
      fs.writeFileSync(options.output, result);
      console.log(chalk.green(`Written to ${options.output}`));
    } else {
      console.log(result);
    }
  });

// Chunk command
program
  .command('chunk')
  .description('Split text into chunks')
  .argument('[text]', 'Text to chunk (or use --file)')
  .option('-f, --file <path>', 'Read text from file')
  .requiredOption('-t, --tokens <number>', 'Maximum tokens per chunk', parseInt)
  .option('-m, --model <model>', 'Model to use', 'gpt-4')
  .option('--overlap <number>', 'Token overlap between chunks', parseInt, 0)
  .option('-o, --output <path>', 'Write chunks to files (adds -1, -2, etc.)')
  .action((text, options) => {
    let content = text;

    if (options.file) {
      content = fs.readFileSync(options.file, 'utf-8');
    }

    if (!content) {
      console.error(chalk.red('Please provide text or use --file'));
      process.exit(1);
    }

    const chunks = chunkText(content, {
      maxTokens: options.tokens,
      model: options.model,
      overlap: options.overlap,
    });

    console.log(chalk.green(`Created ${chunks.length} chunks\n`));

    if (options.output) {
      const ext = options.output.includes('.') ? '' : '.txt';
      const base = options.output.replace(/\.[^.]+$/, '');
      
      chunks.forEach((chunk, i) => {
        const filename = `${base}-${i + 1}${ext || options.output.match(/\.[^.]+$/)?.[0] || '.txt'}`;
        fs.writeFileSync(filename, chunk);
        console.log(`  ${filename} (${countTokens(chunk, options.model)} tokens)`);
      });
    } else {
      chunks.forEach((chunk, i) => {
        console.log(chalk.cyan(`--- Chunk ${i + 1} (${countTokens(chunk, options.model)} tokens) ---`));
        console.log(chunk.slice(0, 200) + (chunk.length > 200 ? '...' : ''));
        console.log();
      });
    }
  });

// Analyze command
program
  .command('analyze')
  .description('Analyze text and show token statistics')
  .argument('[text]', 'Text to analyze (or use --file)')
  .option('-f, --file <path>', 'Read text from file')
  .option('-m, --model <model>', 'Model to use', 'gpt-4')
  .action((text, options) => {
    let content = text;

    if (options.file) {
      content = fs.readFileSync(options.file, 'utf-8');
    }

    if (!content) {
      console.error(chalk.red('Please provide text or use --file'));
      process.exit(1);
    }

    const stats = analyzeText(content, options.model);
    const contextWindow = getContextWindow(options.model);
    const fillPercent = (stats.totalTokens / contextWindow) * 100;

    console.log(chalk.cyan('\n📊 Token Analysis\n'));
    console.log(`  Model:            ${options.model}`);
    console.log(`  Context Window:   ${contextWindow.toLocaleString()} tokens`);
    console.log();
    console.log(`  Total Tokens:     ${stats.totalTokens.toLocaleString()}`);
    console.log(`  Unique Tokens:    ${stats.uniqueTokens.toLocaleString()}`);
    console.log(`  Avg Token Length: ${stats.avgTokenLength.toFixed(2)} chars`);
    console.log(`  Compression:      ${(stats.compressionRatio * 100).toFixed(2)}%`);
    console.log();
    console.log(`  Context Fill:     ${fillPercent.toFixed(1)}% (${stats.totalTokens.toLocaleString()} / ${contextWindow.toLocaleString()})`);
    console.log();
  });

// Compare command
program
  .command('compare')
  .description('Compare token counts across models')
  .argument('[text]', 'Text to compare (or use --file)')
  .option('-f, --file <path>', 'Read text from file')
  .option('--models <models>', 'Comma-separated list of models', 'gpt-4,gpt-3.5-turbo,claude-3-sonnet')
  .action((text, options) => {
    let content = text;

    if (options.file) {
      content = fs.readFileSync(options.file, 'utf-8');
    }

    if (!content) {
      console.error(chalk.red('Please provide text or use --file'));
      process.exit(1);
    }

    const models = options.models.split(',').map((m: string) => m.trim());
    const results = compareModels(content, models);

    console.log(chalk.cyan('\n📊 Token Comparison\n'));
    
    for (const [model, tokens] of Object.entries(results)) {
      const contextWindow = getContextWindow(model);
      const fill = ((tokens as number) / contextWindow * 100).toFixed(1);
      console.log(`  ${model.padEnd(20)} ${String(tokens).padStart(8)} tokens (${fill}% of ${contextWindow.toLocaleString()})`);
    }
    console.log();
  });

// Models command
program
  .command('models')
  .description('List supported models and their context windows')
  .action(() => {
    console.log(chalk.cyan('\n📋 Supported Models\n'));
    
    const sorted = Object.entries(MODEL_CONTEXT_WINDOWS).sort((a, b) => b[1] - a[1]);
    
    for (const [model, contextWindow] of sorted) {
      console.log(`  ${model.padEnd(25)} ${contextWindow.toLocaleString().padStart(10)} tokens`);
    }
    console.log();
  });

program.parse();
