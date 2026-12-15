import { createInterface } from "node:readline";
import { setTimeout as sleep } from "node:timers/promises";
import type { Command } from "commander";
import { pendingApprovals, resolveApproval } from "@/lib/agent/approvals";
import { cancelAgentTurn, isAgentBusy, liveAgentStep, startAgentTurn, undoAgentTurn, type TurnOptions } from "@/lib/agent/run";
import { trackJobs } from "@/lib/jobs";
import type { VideoGen } from "@/lib/videogen";
import { printProgress, type CliIO } from "./io";

// The assistant is the studio's chat, not the editing engine: in the split it goes with the agent, not
// @videogen/core. It still edits through the same project and job tracking as the other commands.

async function followTurn(id: string, cancel: () => void) {
  let question: ReturnType<typeof createInterface> | undefined;
  let asking: string | undefined;
  let last = "";
  try {
    while (isAgentBusy(id)) {
      const step = liveAgentStep(id);
      if (step && step !== last) console.error(step);
      last = step ?? "";
      const pending = pendingApprovals(id)[0];
      if (pending?.id !== asking) {
        question?.close();
        asking = pending?.id;
        if (pending) {
          if (!process.stdin.isTTY || !process.stderr.isTTY) {
            console.error(`Sin terminal interactiva. Permiso rechazado para ${pending.title}.`);
            resolveApproval(id, pending.id, false);
          } else {
            question = createInterface({ input: process.stdin, output: process.stderr });
            question.once("SIGINT", cancel);
            question.once("close", () => resolveApproval(id, pending.id, false));
            question.question(`\n${pending.title}\n${pending.detail}\n¿Permitir? [s/N] `, answer => {
              resolveApproval(id, pending.id, /^(s|sí|si|y|yes)$/i.test(answer.trim()));
              question?.close();
            });
          }
        }
      }
      await sleep(250);
    }
  } finally {
    question?.close();
  }
}

export function assistantCommands(program: Command, io: CliIO, editor: VideoGen) {
  program.command("ask <project> <message>").description("Editar con el asistente y los permisos configurados en el estudio")
    .action(async (id, message) => {
      const project = editor.project(id);
      const jobs = trackJobs({ onProgress: printProgress });
      const cancel = () => { cancelAgentTurn(id); jobs.cancel(); };
      let reply: Parameters<NonNullable<TurnOptions["onReply"]>>[0] | undefined;
      let failed = false;
      const turn = startAgentTurn(id, message, {
        deps: jobs.deps,
        onReply(saved, error) { reply = saved; failed = error; },
      });
      if (!turn.ok) throw new Error(turn.error);
      process.once("SIGINT", cancel);
      try {
        await followTurn(id, cancel);
        const outputs = await jobs.finish();
        if (!reply) throw new Error("El asistente terminó sin respuesta.");
        const { id: messageId, text, actions, suggestions } = reply;
        if (failed) throw new Error(text);
        io.print({ messageId, text, actions, suggestions, revision: project.timeline().revision, ...outputs },
          [text, ...outputs.videos.map(v => v.path), ...suggestions.map(s => JSON.stringify(s)), `Mensaje ${messageId}`].join("\n"));
      } finally {
        process.off("SIGINT", cancel);
      }
    });

  program.command("undo <project> <messageId>").description("Deshacer un turno del asistente si la revisión sigue vigente")
    .action((id, messageId) => {
      const result = undoAgentTurn(id, messageId);
      if (!result.ok) throw new Error(result.error);
      io.print({ revision: editor.project(id).timeline().revision });
    });
}
