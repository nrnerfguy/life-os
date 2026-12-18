import React, { useEffect, useState } from 'react';
import { api } from '../api.js';
import Loading from '../Loading.jsx';

const empty = { name: '', ingredients: '', instructions: '' };

function lineCount(text) {
  return text.split('\n').filter((line) => line.trim()).length;
}

function RecipeMeta({ recipe }) {
  const parts = [];
  const ing = lineCount(recipe.ingredients);
  const steps = lineCount(recipe.instructions);
  if (ing) parts.push(`${ing} ${ing === 1 ? 'ingredient' : 'ingredients'}`);
  if (steps) parts.push(`${steps} ${steps === 1 ? 'step' : 'steps'}`);
  if (parts.length === 0) return null;
  return <p className="hint">{parts.join(', ')}</p>;
}

export default function Recipes() {
  const [items, setItems] = useState(null);
  const [error, setError] = useState('');
  const [form, setForm] = useState(empty);
  const [openId, setOpenId] = useState(null);

  async function load() {
    try {
      setItems(await api.get('/recipes'));
      setError('');
    } catch (err) {
      setError(err.message);
    }
  }

  useEffect(() => {
    load();
  }, []);

  async function submit(e) {
    e.preventDefault();
    if (!form.name.trim()) return;
    setError('');
    try {
      await api.post('/recipes', form);
      setForm(empty);
      await load();
    } catch (err) {
      setError(err.message);
    }
  }

  async function remove(id, name) {
    if (!window.confirm(`Delete the recipe "${name}"? Meals that use it stay on your plan.`)) return;
    try {
      await api.del(`/recipes/${id}`);
      await load();
    } catch (err) {
      setError(err.message);
    }
  }

  if (!items) {
    return (
      <div className="view">
        {error ? <div className="alert">{error}</div> : <Loading />}
      </div>
    );
  }

  return (
    <div className="view">
      <header className="view-head">
        <div>
          <h1 className="view-title">Recipes</h1>
          <p className="view-sub">Save the meals you cook, then pick them when you plan your day.</p>
        </div>
      </header>

      {error && <div className="alert">{error}</div>}

      <div className="recipes-layout">
        <section className="card">
          <h2>Add a recipe</h2>
          <form className="stack-form" onSubmit={submit}>
            <label className="field">
              <span>Name</span>
              <input
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
                placeholder="e.g. Chicken rice bowl"
              />
            </label>
            <label className="field">
              <span>Ingredients, one per line</span>
              <textarea
                rows={5}
                value={form.ingredients}
                onChange={(e) => setForm({ ...form, ingredients: e.target.value })}
                placeholder={'200g chicken breast\n1 cup rice\nHot sauce'}
              />
            </label>
            <label className="field">
              <span>Steps</span>
              <textarea
                rows={5}
                value={form.instructions}
                onChange={(e) => setForm({ ...form, instructions: e.target.value })}
                placeholder={'1. Cook the rice.\n2. Pan fry the chicken.'}
              />
            </label>
            <div>
              <button className="btn primary" type="submit" disabled={!form.name.trim()}>
                Save recipe
              </button>
            </div>
          </form>
        </section>

        <div className="recipe-list">
          {items.length === 0 && (
            <div className="card empty-card">
              <p>No recipes saved yet. Add your first recipe and it will show up here.</p>
            </div>
          )}
          {items.map((r) => (
            <article className="card recipe-card" key={r.id}>
              <div className="card-head">
                <h2>{r.name}</h2>
                <button
                  className="icon-btn"
                  onClick={() => remove(r.id, r.name)}
                  aria-label={`Delete recipe: ${r.name}`}
                >
                  ×
                </button>
              </div>
              <RecipeMeta recipe={r} />
              <div>
                <button
                  className="btn soft small"
                  onClick={() => setOpenId(openId === r.id ? null : r.id)}
                  aria-expanded={openId === r.id}
                >
                  {openId === r.id ? 'Hide recipe' : 'View recipe'}
                </button>
              </div>
              {openId === r.id && (
                <div className="recipe-body">
                  {r.ingredients && (
                    <div>
                      <h3 className="sub">Ingredients</h3>
                      <pre>{r.ingredients}</pre>
                    </div>
                  )}
                  {r.instructions && (
                    <div>
                      <h3 className="sub">Steps</h3>
                      <pre>{r.instructions}</pre>
                    </div>
                  )}
                  {!r.ingredients && !r.instructions && (
                    <p className="empty">This recipe only has a name so far.</p>
                  )}
                </div>
              )}
            </article>
          ))}
        </div>
      </div>
    </div>
  );
}
