import { t as translate, localizedLabels, getLocale } from "@/lib/i18n";
import Link from "next/link";
import { io } from "next/cache";
import { Suspense } from "react";
import { getAppSettings } from "@/lib/app-settings";
import { videoView } from "@/lib/pipeline/steps/video";
import { latestVideo, listProjects, projectCover } from "@/lib/projects";
import { projectLibraryAssets } from "@/lib/global-assets";
import { AppNav } from "./app-nav";
import { NewProjectForm } from "./new-project-form";
import { ProjectCardMenu } from "./project-card-menu";
import { ProjectGallery } from "./project-gallery";
import "./home.css";

export default function HomePage() {
  return (
    <div className="home">
      <AppNav current="projects" />
      <main className="home-main home-workspace">
        <section className="home-hero" aria-labelledby="new-project-title">
          <h1 id="new-project-title">{translate("Create a video")}</h1>
          <Suspense fallback={<p className="home-loading" role="status">{translate("Loading project options…")}</p>}>
            <NewProject />
          </Suspense>
        </section>
        <Suspense fallback={<p className="home-loading" role="status">{translate("Loading projects…")}</p>}>
          <ProjectGrid />
        </Suspense>
      </main>
    </div>
  );
}

async function NewProject() {
  await io();
  const { defaults } = getAppSettings();
  return <NewProjectForm defaultPreset={defaults.preset} defaultFormat={defaults.format} />;
}

async function ProjectGrid() {
  await io();
  const projects = listProjects();
  const dateFormat = new Intl.DateTimeFormat(getLocale(), { day: "numeric", month: "short" });
  return <ProjectGallery projects={projects.map((p) => {
    const cover = projectCover(p.id);
    const name = p.title || p.topic || translate("Untitled");
    const raw = latestVideo(p.id);
    const latest = raw ? videoView(raw) : null;
    const downloadUrl = latest?.status === "done" && latest.outputPath ? `/api/files/${latest.outputPath}?v=${latest.updatedAt.getTime()}&download=1` : null;
    const badge = latest ? BADGES[latest.status] : null;
    const montage = p.edit.clips.length || p.edit.overlays.length;
    const summary = montage
      ? translate("{0} clips · {1} text overlays", p.edit.clips.length, p.edit.overlays.length)
      : p.sceneCount ? translate("{0} scenes", p.sceneCount) : translate("Empty project");
    return {
      id: p.id,
      name,
      card: (
        <>
          <Link href={`/projects/${p.id}`} className="project-card-link">
            <div className="project-card-cover">
              {cover ? (
                // eslint-disable-next-line @next/next/no-img-element -- the source is a project or stock thumbnail
                <img src={cover} alt="" loading="lazy" />
              ) : (
                <span className="project-card-empty">
                  <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden><rect x="3" y="5" width="18" height="14" rx="2" /><path d="m10 9 5 3-5 3V9Z" /></svg>
                  {translate("No preview")}
                </span>
              )}
              <span className="project-card-format">{p.format === "vertical" ? "9:16" : "16:9"}</span>
              {badge && <span className={`project-card-badge ${badge[1]}`}>{badge[0]}</span>}
            </div>
            <p className="project-card-title">{name}</p>
            <p className="project-card-meta">{dateFormat.format(p.updatedAt)} · {summary}</p>
          </Link>
          <ProjectCardMenu id={p.id} name={name} downloadUrl={downloadUrl} libraryCount={projectLibraryAssets(p.id).length} />
        </>
      ),
    };
  })} />;
}

const BADGES = localizedLabels((translate) => ({
  queued: [translate("Generating"), "is-busy"],
  composing: [translate("Generating"), "is-busy"],
  rendering: [translate("Rendering"), "is-busy"],
  done: [translate("Video ready"), "is-done"],
  cancelled: [translate("Cancelled"), ""],
  error: [translate("Export failed"), "is-error"],
} as const));
