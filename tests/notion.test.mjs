import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  findColumnIndex,
  formatCellText,
  formatDayText,
  parseCellText,
  parseDayText,
  parseTableBlocks,
  richTextForRow,
  tableToClientData,
} from '../server/notion.js';

test('parseDayText reads Notion and ISO day labels', () => {
  assert.equal(parseDayText('July 5, 2026'), '2026-07-05');
  assert.equal(parseDayText('Oct 19, 2026'), '2026-10-19');
  assert.equal(parseDayText('2026-12-19'), '2026-12-19');
  assert.equal(parseDayText('December 19th, 2026'), '2026-12-19');
  assert.equal(parseDayText('Feb 30, 2026'), null);
  assert.equal(parseDayText('Someday'), null);
});

test('formatDayText writes the Notion day label', () => {
  assert.equal(formatDayText('2026-12-19'), 'Dec 19, 2026');
  assert.equal(formatDayText('2026-01-01'), 'Jan 1, 2026');
});

test('parseCellText and formatCellText keep weights and reps', () => {
  assert.deepEqual(parseCellText('45lbs - 8 reps'), {
    text: '45lbs - 8 reps',
    weight: 45,
    reps: 8,
    qualifier: '',
  });
  assert.equal(parseCellText('30 lbs each').weight, 30);
  assert.equal(parseCellText('30 lbs each').qualifier, 'each');
  assert.equal(parseCellText('85+ extra lbs').qualifier, 'extra');
  assert.equal(parseCellText('45lbs - 8 reps').reps, 8);
  assert.equal(parseCellText('!').weight, null);
  assert.equal(formatCellText(45, 8), '45lbs - 8 reps');
  assert.equal(formatCellText(47.5, 10), '47.5lbs - 10 reps');
  assert.equal(formatCellText(50, null), '50lbs');
});

function textCell(text) {
  return text ? [{ type: 'text', text: { content: text }, plain_text: text }] : [];
}

test('parseTableBlocks and tableToClientData read a workout table', () => {
  const blocks = [
    {
      id: 'head',
      type: 'table_row',
      table_row: { cells: [textCell('Day'), textCell('Place'), textCell('Bench'), textCell('Squat')] },
    },
    {
      id: 'row1',
      type: 'table_row',
      table_row: {
        cells: [
          textCell('Dec 19, 2026'),
          textCell('Crunch'),
          textCell('45lbs - 8 reps'),
          textCell(''),
        ],
      },
    },
    {
      id: 'row2',
      type: 'table_row',
      table_row: {
        cells: [
          textCell('Dec 20, 2026'),
          textCell('Goodlife'),
          textCell('50lbs - 5 reps'),
          textCell('95lbs - 5 reps'),
        ],
      },
    },
  ];
  const parsed = parseTableBlocks(blocks);
  assert.deepEqual(parsed.headers, ['Day', 'Place', 'Bench', 'Squat']);
  assert.equal(parsed.rows.length, 2);
  assert.equal(parsed.rows[0].date, '2026-12-19');
  assert.equal(parsed.rows[0].cells.Bench.weight, 45);
  assert.equal(findColumnIndex(parsed, 'Bench'), 2);
  assert.equal(findColumnIndex(parsed, 'Day'), -1);
  assert.equal(findColumnIndex(parsed, 'Missing'), -1);

  const data = tableToClientData(parsed, 'Workout Weight');
  assert.equal(data.pageTitle, 'Workout Weight');
  assert.deepEqual(data.exercises, ['Bench', 'Squat']);
  assert.deepEqual(data.places, ['Crunch', 'Goodlife']);
  assert.equal(data.days[0].entries.Bench.text, '45lbs - 8 reps');
  assert.equal(data.days[1].entries.Squat.weight, 95);
});

test('richTextForRow keeps links and text', () => {
  const kept = richTextForRow([
    {
      type: 'text',
      plain_text: 'notes',
      text: { content: 'notes', link: { url: 'https://example.com' } },
      annotations: { bold: true },
    },
  ]);
  assert.equal(kept.length, 1);
  assert.equal(kept[0].text.content, 'notes');
  assert.deepEqual(kept[0].text.link, { url: 'https://example.com' });
  assert.deepEqual(kept[0].annotations, { bold: true });
  assert.deepEqual(richTextForRow(undefined), []);
});
