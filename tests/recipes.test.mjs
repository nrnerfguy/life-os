import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanText, decodeEntities, extractRecipeFromHtml } from '../server/recipes.js';

const PAGE_URL = 'https://recipes.example.com/lentil-soup';

function pageWith(data) {
  return `<!doctype html><html><head><script type="application/ld+json">${JSON.stringify(
    data
  )}</script></head><body></body></html>`;
}

test('decodeEntities and cleanText strip tags and decode common entities', () => {
  assert.equal(decodeEntities('Salt &amp; pepper&nbsp;now'), 'Salt & pepper now');
  assert.equal(decodeEntities('&#8217;quote&#x21;'), '\u2019quote!');
  assert.equal(cleanText('<p>  One   <b>two</b>  </p>'), 'One two');
});

test('extractRecipeFromHtml reads a recipe inside @graph', () => {
  const html = pageWith({
    '@context': 'https://schema.org',
    '@graph': [
      { '@type': 'WebPage', name: 'Site' },
      {
        '@type': ['Recipe'],
        name: 'Lentil Soup',
        publisher: { name: 'Example Kitchen' },
        recipeYield: '4 servings',
        image: ['https://cdn.example.com/soup.jpg'],
        recipeIngredient: ['1 cup lentils', '2 cups\nwater'],
        recipeInstructions: [
          { '@type': 'HowToStep', text: 'Rinse the lentils.' },
          { '@type': 'HowToStep', text: '<p>Boil until soft.</p>' },
        ],
        nutrition: {
          '@type': 'NutritionInformation',
          calories: '250 calories',
          proteinContent: '16 g',
          unknownField: 'ignored',
        },
      },
    ],
  });
  const recipe = extractRecipeFromHtml(html, PAGE_URL);
  assert.ok(recipe);
  assert.equal(recipe.name, 'Lentil Soup');
  assert.equal(recipe.siteName, 'Example Kitchen');
  assert.equal(recipe.sourceUrl, PAGE_URL);
  assert.equal(recipe.servings, '4 servings');
  assert.equal(recipe.imageUrl, 'https://cdn.example.com/soup.jpg');
  assert.deepEqual(recipe.ingredients, ['1 cup lentils', '2 cups', 'water']);
  assert.deepEqual(recipe.steps, ['Rinse the lentils.', 'Boil until soft.']);
  assert.deepEqual(recipe.nutrition, {
    calories: '250 calories',
    proteinContent: '16 g',
  });
});

test('extractRecipeFromHtml resolves a relative image and uses the host name', () => {
  const html = pageWith({
    '@type': 'https://schema.org/Recipe',
    name: 'Toast',
    image: { url: '/images/toast.png' },
    recipeIngredient: ['1 slice bread'],
    recipeInstructions: 'Toast the bread.',
  });
  const recipe = extractRecipeFromHtml(html, PAGE_URL);
  assert.equal(recipe.siteName, 'recipes.example.com');
  assert.equal(recipe.imageUrl, 'https://recipes.example.com/images/toast.png');
  assert.deepEqual(recipe.steps, ['Toast the bread.']);
  assert.equal(recipe.servings, '');
});

test('extractRecipeFromHtml returns null when the page has no recipe data', () => {
  assert.equal(extractRecipeFromHtml('<html><body>No recipe here</body></html>', PAGE_URL), null);
  assert.equal(
    extractRecipeFromHtml(pageWith({ '@type': 'Article', name: 'News' }), PAGE_URL),
    null
  );
  assert.equal(
    extractRecipeFromHtml(pageWith({ '@type': 'Recipe', recipeIngredient: ['Salt'] }), PAGE_URL),
    null
  );
});
