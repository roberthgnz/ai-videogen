"use client";

import { useState, type ReactNode } from "react";
import { t as translate } from "@/lib/i18n";

const normalize = (value: string) => value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();

export function ProjectGallery({ projects }: { projects: { id: string; name: string; card: ReactNode }[] }) {
  const [query, setQuery] = useState("");
  const search = normalize(query.trim());
  const shown = search ? projects.filter(({ name }) => normalize(name).includes(search)) : projects;

  return (
    <section aria-labelledby="projects-title" className="home-projects">
      <div className="home-projects-head">
        <div>
          <h2 id="projects-title">{translate("Your projects")}</h2>
          {projects.length > 0 && (
            <span className="home-project-count" aria-live="polite">
              {search ? translate("{0} of {1}", shown.length, projects.length) : projects.length}
            </span>
          )}
        </div>
        {projects.length > 0 && (
          <label className="home-project-search">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden><circle cx="11" cy="11" r="6" /><path d="m16 16 4 4" /></svg>
            <span className="sr-only">{translate("Search projects by name")}</span>
            <input type="search" value={query} placeholder={translate("Search projects")} onChange={(event) => setQuery(event.target.value)} />
          </label>
        )}
      </div>
      {shown.length > 0 ? (
        <ul className="home-grid">
          {shown.map(({ id, card }) => <li key={id} className="project-card">{card}</li>)}
        </ul>
      ) : (
        <div className="home-project-empty">
          <p>{search ? translate("No projects match your search.") : translate("Your projects will appear here as you create them.")}</p>
        </div>
      )}
    </section>
  );
}
