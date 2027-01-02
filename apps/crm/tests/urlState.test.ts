import { describe, expect, it } from "vitest";
import { statusToneClass } from "../src/client/statusTone.js";
import { buildWorkspaceUrlSearch, readWorkspaceUrlState } from "../src/client/urlState.js";

describe("urlState helper", () => {
  it("parses defaults safely and ignores invalid query parameters", () => {
    const parsed = readWorkspaceUrlState("?view=invalid&when=bogus&sort=unknown&dir=sideways&customer=abc");
    expect(parsed).toEqual({
      filters: {
        name: "",
        phone: "",
        email: "",
        nextContact: "",
        status: "",
        product: "",
      },
      sortKey: "next_contact_date",
      sortDir: "asc",
      drawerCustomerId: null,
    });
  });

  it("round-trips tab, filters, sort, and drawerCustomerId while omitting defaults", () => {
    const search = buildWorkspaceUrlSearch({
      tab: "archive",
      filters: {
        name: "דנה",
        phone: "",
        email: "",
        nextContact: "overdue_today",
        status: "hot",
        product: "sing_along",
      },
      sortKey: "full_name",
      sortDir: "desc",
      drawerCustomerId: 12,
    });
    expect(search).toBe("?view=archive&q=%D7%93%D7%A0%D7%94&when=overdue_today&status=hot&product=sing_along&sort=full_name&dir=desc&customer=12");

    const parsed = readWorkspaceUrlState(search);
    expect(parsed.tab).toBe("archive");
    expect(parsed.filters.name).toBe("דנה");
    expect(parsed.filters.nextContact).toBe("overdue_today");
    expect(parsed.filters.status).toBe("hot");
    expect(parsed.filters.product).toBe("sing_along");
    expect(parsed.sortKey).toBe("full_name");
    expect(parsed.sortDir).toBe("desc");
    expect(parsed.drawerCustomerId).toBe(12);

    const noProductSearch = buildWorkspaceUrlSearch({
      tab: "all",
      filters: {
        name: "",
        phone: "",
        email: "",
        nextContact: "",
        status: "",
        product: "__none__",
      },
      sortKey: "next_contact_date",
      sortDir: "asc",
      drawerCustomerId: null,
    });
    expect(noProductSearch).toBe("?product=__none__");
    expect(readWorkspaceUrlState(noProductSearch).filters.product).toBe("__none__");

    const empty = buildWorkspaceUrlSearch({
      tab: "all",
      filters: {
        name: "",
        phone: "",
        email: "",
        nextContact: "",
        status: "",
        product: "",
      },
      sortKey: "next_contact_date",
      sortDir: "asc",
      drawerCustomerId: null,
    });
    expect(empty).toBe("");
  });

  it("round-trips performances section, month, and view mode and ignores invalid values", () => {
    const search = buildWorkspaceUrlSearch({
      tab: "all",
      filters: {
        name: "",
        phone: "",
        email: "",
        nextContact: "",
        status: "",
        product: "",
      },
      sortKey: "next_contact_date",
      sortDir: "asc",
      drawerCustomerId: null,
      section: "performances",
      month: "2027-04",
      perfView: "list",
    });
    expect(search).toBe("?section=performances&month=2027-04&pview=list");

    expect(readWorkspaceUrlState(search)).toMatchObject({
      section: "performances",
      month: "2027-04",
      perfView: "list",
    });

    const invalid = readWorkspaceUrlState("?section=unknown&month=2027-13&pview=grid&week=2027-02-30");
    expect(invalid.section).toBeUndefined();
    expect(invalid.month).toBeUndefined();
    expect(invalid.week).toBeUndefined();
    expect(invalid.perfView).toBeUndefined();

    const weekSearch = buildWorkspaceUrlSearch({
      tab: "all",
      filters: {
        name: "",
        phone: "",
        email: "",
        nextContact: "",
        status: "",
        product: "",
      },
      sortKey: "next_contact_date",
      sortDir: "asc",
      drawerCustomerId: null,
      section: "performances",
      week: "2026-12-20",
      perfView: "week",
    });
    expect(weekSearch).toBe("?section=performances&week=2026-12-20&pview=week");
    expect(readWorkspaceUrlState(weekSearch)).toMatchObject({
      section: "performances",
      week: "2026-12-20",
      perfView: "week",
    });
  });

  it("round-trips settings section and settingsTab (stab) while omitting default general tab", () => {
    const baseFilters = {
      name: "",
      phone: "",
      email: "",
      nextContact: "" as const,
      status: "",
      product: "",
    };

    const defaultSettingsSearch = buildWorkspaceUrlSearch({
      tab: "all",
      filters: baseFilters,
      sortKey: "next_contact_date",
      sortDir: "asc",
      drawerCustomerId: null,
      section: "settings",
      settingsTab: "general",
    });
    expect(defaultSettingsSearch).toBe("?section=settings");
    expect(readWorkspaceUrlState(defaultSettingsSearch)).toMatchObject({
      section: "settings",
    });

    const templatesSearch = buildWorkspaceUrlSearch({
      tab: "all",
      filters: baseFilters,
      sortKey: "next_contact_date",
      sortDir: "asc",
      drawerCustomerId: null,
      section: "settings",
      settingsTab: "templates",
    });
    expect(templatesSearch).toBe("?section=settings&stab=templates");
    expect(readWorkspaceUrlState(templatesSearch)).toMatchObject({
      section: "settings",
      settingsTab: "templates",
    });

    const invalidTab = readWorkspaceUrlState("?section=settings&stab=bogus");
    expect(invalidTab.section).toBe("settings");
    expect(invalidTab.settingsTab).toBeUndefined();
  });

  it("round-trips balances workspace tab and optional month query param", () => {
    const baseFilters = {
      name: "",
      phone: "",
      email: "",
      nextContact: "" as const,
      status: "",
      product: "",
    };

    const search = buildWorkspaceUrlSearch({
      section: "customers",
      tab: "balances",
      month: "2027-02",
      filters: baseFilters,
      sortKey: "next_contact_date",
      sortDir: "asc",
      drawerCustomerId: null,
    });
    expect(search).toBe("?view=balances&month=2027-02");
    expect(readWorkspaceUrlState(search)).toMatchObject({
      tab: "balances",
      month: "2027-02",
    });

    const withoutMonth = buildWorkspaceUrlSearch({
      section: "customers",
      tab: "balances",
      balancesMode: "due_date",
      filters: baseFilters,
      sortKey: "next_contact_date",
      sortDir: "asc",
      drawerCustomerId: null,
    });
    expect(withoutMonth).toBe("?view=balances");
    expect(readWorkspaceUrlState(withoutMonth)).toMatchObject({
      tab: "balances",
    });

    const eventDateMode = buildWorkspaceUrlSearch({
      section: "customers",
      tab: "balances",
      month: "2027-04",
      balancesMode: "event_date",
      filters: baseFilters,
      sortKey: "next_contact_date",
      sortDir: "asc",
      drawerCustomerId: null,
    });
    expect(eventDateMode).toBe("?view=balances&month=2027-04&bmode=event_date");
    expect(readWorkspaceUrlState(eventDateMode)).toMatchObject({
      tab: "balances",
      month: "2027-04",
      balancesMode: "event_date",
    });

    const invalidMode = readWorkspaceUrlState("?view=balances&bmode=bogus");
    expect(invalidMode.balancesMode).toBeUndefined();
  });
});

describe("statusTone helper", () => {
  it("maps canonical keys and custom Hebrew labels to semantic tone classes", () => {
    expect(statusToneClass("hot", "לקוח חם")).toBe("tone-hot");
    expect(statusToneClass("active", "לקוח פעיל")).toBe("tone-active");
    expect(statusToneClass("interested", "מתעניין")).toBe("tone-interested");
    expect(statusToneClass("new", "חדש")).toBe("tone-new");
    expect(statusToneClass("irrelevant", "לא רלוונטי")).toBe("tone-muted");
    expect(statusToneClass("st_custom", "נשלחה הצעה")).toBe("tone-interested");
    expect(statusToneClass("st_other", "אחר")).toBe("");
  });
});
