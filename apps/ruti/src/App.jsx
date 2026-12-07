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

const sideNames = (item) => (item.side_dishes ?? []).map((s) => s.translations?.[HE]).filter(Boolean);

// When 2+ dishes in a menu share the exact same side dishes, hoist them once to the section header.
function commonSidesOf(dishes) {
  const counts = new Map();
  for (const item of dishes) {
    const names = sideNames(item);
    if (!names.length) continue;
    const key = names.join(' · ');
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  let best = null;
  let max = 1;
  for (const [key, count] of counts) {
    if (count > max) {
      best = key;
      max = count;
    }
  }
  return best;
}

function hasExtraDetails(item, commonSides) {
  const { dish } = item;
  const sidesKey = sideNames(item).join(' · ');
  return Boolean(
    (dish.customizations ?? []).length > 0 ||
      (dish.allergies ?? []).length > 0 ||
      (sidesKey && sidesKey !== commonSides),
  );
}

function DishRow({ item, open, onToggle, commonSides }) {
  const { dish, stock_quantity: stock } = item;
  const t = dish.translations?.[HE] ?? {};
  const [imgOk, setImgOk] = useState(Boolean(dish.image_url));
  const sides = sideNames(item);
  const options = (dish.customizations ?? []).map((c) => c.translations?.[HE]).filter(Boolean);
  const tags = dish.tags ?? [];
  const allergies = dish.allergies ?? [];
  const expandable = hasExtraDetails(item, commonSides);
  const isOpen = expandable && open;

  const headerContent = (
    <div className="item-main">
      {imgOk && (
        <img
          className="icon"
          src={dish.image_url}
          alt=""
          referrerPolicy="no-referrer"
          onError={() => setImgOk(false)}
        />
      )}
      <div className="item-text">
        <div className="item-title-line">
          <span className="item-name">{t.name}</span>
          {tags.map((tag) => (
            <span key={tag.id} className="tag">
              {tag.translations?.[HE]}
            </span>
          ))}
          {stock === 0 && <span className="tag sold-out-tag">אזל מהמלאי</span>}
        </div>
        {t.description && <p className="item-desc">{t.description}</p>}
      </div>
      {expandable && (
        <span className="chev" aria-hidden="true">
          {isOpen ? '▴' : '▾'}
        </span>
      )}
    </div>
  );

  return (
    <article className={`item${isOpen ? ' open' : ''}${stock === 0 ? ' sold-out' : ''}`}>
      {expandable ? (
        <button type="button" className="item-btn" onClick={onToggle} aria-expanded={isOpen}>
          {headerContent}
        </button>
      ) : (
        <div className="item-static">{headerContent}</div>
      )}
      {isOpen && (
        <div className="item-details">
          {sides.length > 0 && (
            <p className="det-row">
              <span className="det-label">תוספות:</span>
              {sides.join(' · ')}
            </p>
          )}
          {options.length > 0 && (
            <p className="det-row">
              <span className="det-label">אפשרויות:</span>
              {options.join(' · ')}
            </p>
          )}
          {allergies.length > 0 && (
            <div className="chips">
              <span className="det-label">אלרגנים:</span>
              {allergies.map((a) => (
                <span key={a.id} className="chip allergen">
                  {a.translations?.[HE]}
                </span>
              ))}
            </div>
          )}
        </div>
      )}
    </article>
  );
}

// A menu is either a flat list of dishes or a list of categories, each with its own dishes.
function groupsOf(menu) {
  const active = (list = []) => list.filter((d) => d.dish && d.dish.is_active !== false);
  if (menu.categories) {
    return menu.categories
      .filter((c) => c.category?.is_active !== false)
      .map((c) => ({
        key: c.category_id,
        title: c.category?.translations?.[HE]?.name,
        description: c.category?.translations?.[HE]?.description,
        dishes: active(c.dishes),
      }))
      .filter((g) => g.dishes.length > 0);
  }
  const dishes = active(menu.dishes);
  return dishes.length ? [{ key: 'all', title: null, description: null, dishes }] : [];
}

function starterGroupsOf(menu) {
  const items = (menu.starter_dishes ?? [])
    .filter((s) => s.starter_dish && s.starter_dish.is_active !== false)
    .sort(
      (a, b) =>
        (a.starter_dish.category_id ?? 0) - (b.starter_dish.category_id ?? 0) ||
        (a.starter_dish.display_order ?? 0) - (b.starter_dish.display_order ?? 0),
    );
  const byCategory = new Map();
  for (const s of items) {
    const title = s.category_name ?? s.starter_dish.category_name ?? '';
    const key = s.starter_dish.category_id ?? title;
    if (!byCategory.has(key)) byCategory.set(key, { key, title, items: [] });
    byCategory.get(key).items.push(s);
  }
  return [...byCategory.values()];
}

const isSimpleGroup = (group) =>
  Boolean(group.title) &&
  group.dishes.every((item) => {
    const d = item.dish;
    const t = d.translations?.[HE] ?? {};
    return (
      !t.description &&
      !(item.side_dishes ?? []).length &&
      !(d.customizations ?? []).length &&
      !(d.tags ?? []).length &&
      !(d.allergies ?? []).length
    );
  });

const dishCount = (menu) => groupsOf(menu).reduce((sum, g) => sum + g.dishes.length, 0);

function MenuSection({ title, showTitle, menu }) {
  const groups = groupsOf(menu);
  const starterGroups = starterGroupsOf(menu);
  const allDishes = groups.flatMap((g) => g.dishes);
  const commonSides = commonSidesOf(allDishes);
  const anyExpandable = allDishes.some((d) => hasExtraDetails(d, commonSides));
  const [openIds, setOpenIds] = useState(() => new Set());
  const allOpen =
    anyExpandable &&
    allDishes.filter((d) => hasExtraDetails(d, commonSides)).every((d) => openIds.has(d.menu_dish_id));

  const toggleOne = (id) =>
    setOpenIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const toggleAll = () =>
    setOpenIds(allOpen ? new Set() : new Set(allDishes.filter((d) => hasExtraDetails(d, commonSides)).map((d) => d.menu_dish_id)));

  const compactCategories = groups.length > 0 && groups.every(isSimpleGroup);

  return (
    <section>
      {showTitle && title && <h2 className="section-title">{title}</h2>}
      {menu.menu_date && menu.menu_date !== todayIsrael() && (
        <p className="notice">התפריט המוצג הוא לתאריך {formatDate(menu.menu_date)}, ולא להיום.</p>
      )}
      {groups.length === 0 && starterGroups.length === 0 && <p className="notice">אין מנות בתפריט.</p>}

      {(commonSides || anyExpandable) && (
        <div className="meta-strip">
          {commonSides ? (
            <span>
              תוספות: <strong>{commonSides}</strong>
            </span>
          ) : (
            <span />
          )}
          {anyExpandable && (
            <button type="button" className="expand-all" onClick={toggleAll}>
              {allOpen ? 'הסתר פרטים' : 'הצג אלרגנים ואפשרויות'}
            </button>
          )}
        </div>
      )}

      {compactCategories ? (
        <div className="sheet">
          {groups.map((g) => (
            <div key={g.key} className="cat-row">
              <div className="cat-head">
                <h3 className="cat-name">{g.title}</h3>
                {g.description && <span className="cat-desc">{g.description}</span>}
              </div>
              <div className="cat-chips">
                {g.dishes.map((d) => {
                  const soldOut = d.stock_quantity === 0;
                  return (
                    <span key={d.menu_dish_id} className={`cat-chip${soldOut ? ' sold-out' : ''}`}>
                      {d.dish.translations?.[HE]?.name}
                      {soldOut && ' (אזל)'}
                    </span>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      ) : (
        groups.map((g) => (
          <div key={g.key} className="group-block">
            {g.title && <h3 className="category-title">{g.title}</h3>}
            <div className="sheet">
              {g.dishes.map((d) => (
                <DishRow
                  key={d.menu_dish_id}
                  item={d}
                  open={openIds.has(d.menu_dish_id)}
                  onToggle={() => toggleOne(d.menu_dish_id)}
                  commonSides={commonSides}
                />
              ))}
            </div>
          </div>
        ))
      )}

      {starterGroups.length > 0 && (
        <div className="starters-block">
          <h3 className="category-title">מנות פתיחה</h3>
          <div className="sheet">
            {starterGroups.map((g) => (
              <div key={g.key} className="cat-row">
                {g.title && <h4 className="cat-name">{g.title}</h4>}
                <div className="cat-chips">
                  {g.items.map((s) => {
                    const t = s.starter_dish.translations?.[HE] ?? {};
                    return (
                      <span key={s.menu_starter_dish_id} className="cat-chip">
                        {t.name}
                        {t.description && <small className="cat-chip-desc"> · {t.description}</small>}
                      </span>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}

export default function App() {
  const [sections, setSections] = useState(null);
  const [activeKey, setActiveKey] = useState(null);
  const [error, setError] = useState(null);

  useEffect(() => {
    fetch('/api/menu', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then((m) => {
        setSections(m.sections);
        setActiveKey((prev) => (m.sections.some((s) => s.key === prev) ? prev : (m.sections[0]?.key ?? null)));
      })
      .catch((e) => setError(e.message));
  }, []);

  const current = sections?.find((s) => s.key === activeKey) ?? sections?.[0] ?? null;

  return (
    <main>
      <header className="top-bar">
        <div className="brand">
          <h1>התפריט היומי</h1>
          <p className="date">{formatDate(todayIsrael())}</p>
        </div>
        <Notify />
      </header>

      {error && <p className="notice error">לא ניתן לטעון את התפריט ({error})</p>}
      {!sections && !error && <p className="notice">טוען תפריט…</p>}

      {sections && sections.length > 1 && (
        <div className="tabs" role="tablist" aria-label="מסעדות">
          {sections.map((s) => {
            const count = dishCount(s.menu);
            const active = current?.key === s.key;
            return (
              <button
                key={s.key}
                type="button"
                role="tab"
                aria-selected={active}
                className={`tab${active ? ' active' : ''}`}
                onClick={() => setActiveKey(s.key)}
              >
                {s.title || s.key}
                {count > 0 && <span className="tab-count">({count})</span>}
              </button>
            );
          })}
        </div>
      )}

      {current && (
        <MenuSection
          key={current.key}
          title={current.title}
          showTitle={sections.length === 1}
          menu={current.menu}
        />
      )}
    </main>
  );
}
