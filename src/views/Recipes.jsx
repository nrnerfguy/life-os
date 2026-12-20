import React, { useEffect, useState } from 'react';
import { api } from '../api.js';
import Loading from '../Loading.jsx';

const MAIN_MACROS = [
  { key: 'calories', label: 'Calories' },
  { key: 'proteinContent', label: 'Protein' },
  { key: 'carbohydrateContent', label: 'Carbs' },
  { key: 'fatContent', label: 'Fat' },
];
const EXTRA_MACROS = [
  { key: 'fiberContent', label: 'Fiber' },
  { key: 'sugarContent', label: 'Sugar' },
  { key: 'saturatedFatContent', label: 'Saturated fat' },
  { key: 'transFatContent', label: 'Trans fat' },
  { key: 'cholesterolContent', label: 'Cholesterol' },
  { key: 'sodiumContent', label: 'Sodium' },
  { key: 'servingSize', label: 'Serving size' },
];

export default function Recipes() {
  const [items, setItems] = useState(null);
  const [selectedId, setSelectedId] = useState(null);
  const [url, setUrl] = useState('');
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [query, setQuery] = useState('');
  const [favoriteBusy, setFavoriteBusy] = useState(false);

  async function load(selectId) {
    try {
      const list = await api.get('/recipes');
      setItems(list);
      setError('');
      setSelectedId((current) => {
        if (selectId) return selectId;
        if (current && list.some((recipe) => recipe.id === current)) return current;
        return list[0]?.id ?? null;
      });
    } catch (err) {
      setError(err.message);
    }
  }

  useEffect(() => {
    load();
  }, []);

  async function importRecipe(e) {
    e.preventDefault();
    const link = url.trim();
    if (!link) return;
    setImporting(true);
    setError('');
    setNotice('');
    try {
      const res = await api.post('/recipes/import', { url: link });
      await load(res.recipe.id);
      setSelectedId(res.recipe.id);
      setUrl('');
      setNotice(
        res.existed
          ? 'That recipe is already in your book. It is open now.'
          : 'Recipe saved to your book.'
      );
    } catch (err) {
      setError(err.message);
    } finally {
      setImporting(false);
    }
  }

  async function remove(id, name) {
    if (!window.confirm(`Remove “${name}” from your recipe book?`)) return;
    setError('');
    setNotice('');
    try {
      await api.del(`/recipes/${id}`);
      await load();
    } catch (err) {
      setError(err.message);
    }
  }

  async function toggleFavorite(recipe) {
    if (favoriteBusy) return;
    setFavoriteBusy(true);
    setError('');
    try {
      const updated = await api.put(`/recipes/${recipe.id}/favorite`, {
        favorite: !recipe.favorite,
      });
      setItems((current) =>
        (current || []).map((item) => (item.id === updated.id ? updated : item))
      );
    } catch (err) {
      setError(err.message);
    } finally {
      setFavoriteBusy(false);
    }
  }

  if (!items) {
    return (
      <div className="view">
        {error ? (
          <div className="alert">
            {error}{' '}
            <button className="btn ghost small" onClick={() => load()}>
              Try again
            </button>
          </div>
        ) : (
          <Loading />
        )}
      </div>
    );
  }

  const search = query.trim().toLowerCase();
  const filtered = !search
    ? items
    : items.filter((recipe) => {
        const fields = [recipe.name, recipe.site_name, ...(recipe.ingredients || [])];
        return fields.some((text) => String(text || '').toLowerCase().includes(search));
      });
  const selected = filtered.find((recipe) => recipe.id === selectedId) || filtered[0] || null;
  const nutrition = selected?.nutrition || {};
  const extraMacros = EXTRA_MACROS.filter((field) => nutrition[field.key]);
  const hasAnyMacro =
    MAIN_MACROS.some((field) => nutrition[field.key]) || extraMacros.length > 0;

  function macroSummary(recipe) {
    const n = recipe.nutrition || {};
    const parts = [];
    if (n.calories) parts.push(n.calories);
    if (n.proteinContent) parts.push(`Protein ${n.proteinContent}`);
    if (n.carbohydrateContent) parts.push(`Carbs ${n.carbohydrateContent}`);
    if (n.fatContent) parts.push(`Fat ${n.fatContent}`);
    return parts.slice(0, 3).join(' · ');
  }

  return (
    <div className="view">
      <header className="view-head">
        <div>
          <h1 className="view-title">Recipes</h1>
          <p className="view-sub">
            Paste a recipe link. Life OS builds a page with the ingredients, macros and photo the
            site publishes.
          </p>
        </div>
      </header>

      {error && (
        <div className="alert" role="alert">
          {error}
        </div>
      )}

      <section className="card">
        <h2>Add from a link</h2>
        <form className="add-row" onSubmit={importRecipe}>
          <input
            type="url"
            className="grow"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            placeholder="https://example.com/best-recipe"
            aria-label="Recipe link"
            disabled={importing}
          />
          <button className="btn primary" type="submit" disabled={importing || !url.trim()}>
            {importing ? 'Reading the page…' : 'Add recipe'}
          </button>
        </form>
        <p className="hint">
          Life OS only uses the recipe data a website publishes for machines (its structured
          recipe data: name, ingredients, steps, nutrition, photo). It does not guess. If a site
          has none, Life OS says so and saves nothing.
        </p>
      </section>

      {notice && (
        <div className="alert success" role="status">
          {notice}
        </div>
      )}

      <div className="recipes-layout">
        <div className="recipe-list" aria-label="Recipe book">
          {items.length > 0 && (
            <div className="recipe-search">
              <input
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search recipes…"
                aria-label="Search recipes"
              />
            </div>
          )}
          {items.length === 0 && (
            <div className="card empty-card">
              <p>
                No recipes yet. Paste your first link above and the recipe page shows up here.
              </p>
            </div>
          )}
          {items.length > 0 && filtered.length === 0 && (
            <div className="card empty-card">
              <p>No recipes match “{query.trim()}”.</p>
            </div>
          )}
          {filtered.map((recipe) => (
            <button
              type="button"
              key={recipe.id}
              className={`recipe-index ${selected?.id === recipe.id ? 'active' : ''}`}
              onClick={() => setSelectedId(recipe.id)}
              aria-pressed={selected?.id === recipe.id}
            >
              {recipe.image_url ? (
                <img className="recipe-thumb" src={recipe.image_url} alt="" loading="lazy" />
              ) : (
                <span className="recipe-thumb placeholder">No photo</span>
              )}
              <span className="recipe-index-copy">
                <span className="recipe-index-name">
                  {recipe.name}
                  {recipe.favorite && (
                    <span className="recipe-fav-mark" aria-label="Favorite">
                      {' '}
                      ★
                    </span>
                  )}
                </span>
                <span className="recipe-index-site">{recipe.site_name || 'Recipe'}</span>
                <span className="recipe-index-macros">
                  {macroSummary(recipe) || 'Macros not listed'}
                </span>
              </span>
            </button>
          ))}
        </div>

        <div className="recipe-detail">
          {!selected ? (
            <div className="card empty-card">
              <p>Pick a recipe on the left, or paste a new link above to add one.</p>
            </div>
          ) : (
            <article className="card recipe-page" key={selected.id}>
              <div className="recipe-page-head">
                <div>
                  <span className="eyebrow">{selected.site_name || 'Recipe'}</span>
                  <h2 className="recipe-page-title">{selected.name}</h2>
                </div>
                <div className="row tight">
                  <button
                    type="button"
                    className={`btn ghost small recipe-favorite-btn ${selected.favorite ? 'on' : ''}`}
                    onClick={() => toggleFavorite(selected)}
                    aria-pressed={!!selected.favorite}
                    disabled={favoriteBusy}
                    title={selected.favorite ? 'Remove from favorites' : 'Add to favorites'}
                  >
                    {selected.favorite ? '★ Favorite' : '☆ Favorite'}
                  </button>
                  <a
                    className="btn ghost small"
                    href={selected.source_url}
                    target="_blank"
                    rel="noreferrer"
                  >
                    Open original ↗
                  </a>
                  <button
                    type="button"
                    className="icon-btn"
                    onClick={() => remove(selected.id, selected.name)}
                    aria-label={`Delete recipe: ${selected.name}`}
                  >
                    ×
                  </button>
                </div>
              </div>

              {selected.image_url ? (
                <img className="recipe-hero" src={selected.image_url} alt={selected.name} />
              ) : (
                <div className="recipe-hero placeholder">No photo was listed on the site.</div>
              )}

              <div className="recipe-meta">
                {selected.servings && (
                  <span className="tag">
                    {/^\d+$/.test(selected.servings.trim())
                      ? `Serves ${selected.servings.trim()}`
                      : selected.servings}
                  </span>
                )}
                <span className="tag">
                  {selected.ingredients.length}{' '}
                  {selected.ingredients.length === 1 ? 'ingredient' : 'ingredients'}
                </span>
                {selected.steps.length > 0 && (
                  <span className="tag">
                    {selected.steps.length} {selected.steps.length === 1 ? 'step' : 'steps'}
                  </span>
                )}
              </div>

              <section>
                <h3 className="sub">Macros</h3>
                <div className="macro-grid">
                  {MAIN_MACROS.map((field) => (
                    <div
                      className={`macro-tile ${nutrition[field.key] ? '' : 'empty'}`}
                      key={field.key}
                    >
                      <span className="macro-label">{field.label}</span>
                      <span className="macro-value">{nutrition[field.key] || 'Not listed'}</span>
                    </div>
                  ))}
                </div>
                {extraMacros.length > 0 && (
                  <p className="macro-extra">
                    {extraMacros.map((field) => `${field.label}: ${nutrition[field.key]}`).join(' · ')}
                  </p>
                )}
                <p className="hint">
                  {hasAnyMacro
                    ? `Values exactly as listed on ${selected.site_name || 'the site'}. Missing values are not estimated.`
                    : 'The site did not list nutrition for this recipe. Life OS does not estimate it.'}
                </p>
              </section>

              <div className="recipe-columns">
                <section>
                  <h3 className="sub">Ingredients</h3>
                  <ul className="ingredients">
                    {selected.ingredients.map((line, index) => (
                      <li key={index}>{line}</li>
                    ))}
                  </ul>
                </section>
                <section>
                  <h3 className="sub">Method</h3>
                  {selected.steps.length === 0 ? (
                    <p className="empty">The site did not list steps for this recipe.</p>
                  ) : (
                    <ol className="steps">
                      {selected.steps.map((line, index) => (
                        <li key={index}>{line}</li>
                      ))}
                    </ol>
                  )}
                </section>
              </div>
            </article>
          )}
        </div>
      </div>
    </div>
  );
}
