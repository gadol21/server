import { useEffect, useState } from 'react';
import Notify from './Notify.jsx';

const HE = '1'; // Hebrew translation key in the API

const todayIsrael = () =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem' }).format(new Date()); // YYYY-MM-DD

const formatDate = (iso) =>
  new Date(`${iso}T12:00:00`).toLocaleDateString('he-IL', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });

function Dish({ item, badge }) {
  const { dish, side_dishes: sides = [], stock_quantity: stock } = item;
  const t = dish.translations?.[HE] ?? {};
  const [imgOk, setImgOk] = useState(Boolean(dish.image_url));
  const allergies = dish.allergies ?? [];
  const tags = dish.tags ?? [];
  const options = dish.customizations ?? [];

  return (
    <article className={`card${stock === 0 ? ' sold-out' : ''}`}>
      <div className="card-body">
        <div className="title">
          {imgOk && (
            <img
              className="icon"
              src={dish.image_url}
              alt=""
              referrerPolicy="no-referrer"
              onError={() => setImgOk(false)}
            />
          )}
          <h2>{t.name}</h2>
          {badge && <span className="chip badge-chip">{badge}</span>}
          {stock === 0 && <span className="chip sold-out-chip">אזל מהמלאי</span>}
        </div>
        {t.description && <p className="desc">{t.description}</p>}

        {sides.length > 0 && (
          <p className="row">
            <span className="label">תוספות:</span>
            {sides.map((s) => s.translations?.[HE]).filter(Boolean).join(' · ')}
          </p>
        )}
        {options.length > 0 && (
          <p className="row">
            <span className="label">אפשרויות:</span>
            {options.map((c) => c.translations?.[HE]).filter(Boolean).join(' · ')}
          </p>
        )}
        {tags.length > 0 && (
          <div className="chips">
            {tags.map((tag) => (
              <span key={tag.id} className="chip">
                {tag.translations?.[HE]}
              </span>
            ))}
          </div>
        )}
        {allergies.length > 0 && (
          <div className="chips">
            <span className="label">אלרגנים:</span>
            {allergies.map((a) => (
              <span key={a.id} className="chip allergen">
                {a.translations?.[HE]}
              </span>
            ))}
          </div>
        )}
      </div>
    </article>
  );
}

// A menu is either a flat list of dishes or a list of categories, each with its own dishes.
function groupsOf(menu) {
  const active = (list = []) => list.filter((d) => d.dish && d.dish.is_active !== false);
  if (menu.categories) {
    return menu.categories
      .filter((c) => c.category?.is_active !== false)
      .map((c) => ({ key: c.category_id, title: c.category?.translations?.[HE]?.name, dishes: active(c.dishes) }))
      .filter((g) => g.dishes.length > 0);
  }
  const dishes = active(menu.dishes);
  return dishes.length ? [{ key: 'all', title: null, dishes }] : [];
}

function startersOf(menu) {
  return (menu.starter_dishes ?? [])
    .filter((s) => s.starter_dish && s.starter_dish.is_active !== false)
    .sort(
      (a, b) =>
        (a.starter_dish.category_id ?? 0) - (b.starter_dish.category_id ?? 0) ||
        (a.starter_dish.display_order ?? 0) - (b.starter_dish.display_order ?? 0),
    );
}

function MenuSection({ title, startersTitle, menu }) {
  const groups = groupsOf(menu);
  const starters = startersOf(menu);
  return (
    <section>
      {title && <h2 className="section-title">{title}</h2>}
      {menu.menu_date && menu.menu_date !== todayIsrael() && (
        <p className="notice">התפריט המוצג הוא לתאריך {formatDate(menu.menu_date)}, ולא להיום.</p>
      )}
      {groups.length === 0 && starters.length === 0 && <p className="notice">אין מנות בתפריט.</p>}
      {groups.map((g) => (
        <div key={g.key}>
          {g.title && <h3 className="category-title">{g.title}</h3>}
          <div className="grid">
            {g.dishes.map((d) => (
              <Dish key={d.menu_dish_id} item={d} />
            ))}
          </div>
        </div>
      ))}
      {starters.length > 0 && (
        <div>
          <h3 className="category-title">{startersTitle || 'מה יש על הבר היום?'}</h3>
          <div className="grid">
            {starters.map((s) => (
              <Dish
                key={s.menu_starter_dish_id}
                item={{ dish: s.starter_dish }}
                badge={s.category_name ?? s.starter_dish?.category_name}
              />
            ))}
          </div>
        </div>
      )}
    </section>
  );
}

export default function App() {
  const [sections, setSections] = useState(null);
  const [error, setError] = useState(null);

  useEffect(() => {
    fetch('/api/menu', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then((m) => setSections(m.sections))
      .catch((e) => setError(e.message));
  }, []);

  return (
    <main>
      <header>
        <h1>התפריט היומי</h1>
        <p className="date">{formatDate(todayIsrael())}</p>
        <Notify />
      </header>

      {error && <p className="notice error">לא ניתן לטעון את התפריט ({error})</p>}
      {!sections && !error && <p className="notice">טוען תפריט…</p>}

      {sections?.map((s) => (
        <MenuSection key={s.key} title={s.title} startersTitle={s.startersTitle} menu={s.menu} />
      ))}
    </main>
  );
}
