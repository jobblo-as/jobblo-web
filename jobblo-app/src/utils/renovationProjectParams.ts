/** The filter fields of "Oppussingsprosjekter" as the screen keeps them ('' = no filter). */
export type ProjectFilterFields = {
  county: string;
  area: string;
  quality: string;
  budgetMin: string;
  budgetMax: string;
  mine: boolean;
};

/** Query string for GET /api/renovation/projects: only the filters that are set. */
export function projectQueryParams(filters: ProjectFilterFields, page: number) {
  const params: Record<string, string> = { page: String(page) };
  for (const key of ['county', 'area', 'quality', 'budgetMin', 'budgetMax'] as const)
    if (filters[key]) params[key] = filters[key];
  if (filters.mine) params.mine = '1';
  return params;
}
