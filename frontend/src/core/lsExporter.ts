import type { MotionType, TpLine, TpPosition, TpProgram, WeldAction } from "../types/fanuc";

export function formatMotionLineText(line: TpLine): string {
  const prefix = line.commented ? "//" : "";
  const posLabel = line.posIndex === 0 ? "..." : String(line.posIndex ?? 1);
  const spdText = line.speedUnit === "WELD_SPEED" ? "WELD_SPEED" : `${line.speed ?? 100}${line.speedUnit ?? "%"}`;
  const termText = line.termType === "CNT" ? `CNT${line.termValue ?? 100}` : "FINE";
  let weldSuffix = "";
  if (line.weldAction === "start") {
    const p = line.weldParams;
    weldSuffix = p ? ` Weld Start[${p[0]},${p[1]}]` : " Weld Start";
  } else if (line.weldAction === "end") {
    const p = line.weldParams;
    weldSuffix = p ? ` Weld End[${p[0]},${p[1]}]` : " Weld End";
  }
  return `${prefix}${line.motionType ?? "J"} ${line.posType ?? "P"}[${posLabel}] ${spdText} ${termText}${weldSuffix}`;
}

export function exportProgramToLs(program: TpProgram): string {
  const name = (program.header.name || "PROGRAM").toUpperCase();
  const linesOut: string[] = [
    `/PROG  ${name}`,
    `/ATTR`,
    `OWNER\t\t= ${program.header.owner || "MNEDITOR"};`,
    `COMMENT\t\t= "${program.header.comment || ""}";`,
    `PROG_SIZE\t= ${program.header.progSize || 0};`,
    `CREATE\t\t= DATE ${program.header.created ? program.header.created.slice(2, 10) : "26-01-01"}  TIME ${program.header.created ? program.header.created.slice(11) : "00:00:00"};`,
    `MODIFIED\t= DATE ${program.header.modified ? program.header.modified.slice(2, 10) : "26-01-01"}  TIME ${program.header.modified ? program.header.modified.slice(11) : "00:00:00"};`,
    `FILE_NAME\t= ;`,
    `VERSION\t\t= 0;`,
    `LINE_COUNT\t= ${program.lines.length};`,
    `MEMORY_SIZE\t= ${program.header.memorySize || 0};`,
    `PROTECT\t\t= READ_WRITE;`,
    `DEFAULT_GROUP\t= 1,*,*,*,*;`,
    `CONTROL_CODE\t= 00000000 00000000;`,
    `/MN`,
  ];

  for (const line of program.lines) {
    const num = String(line.lineNumber).padStart(4, " ");
    const indent = line.kind === "motion" && !line.commented ? "" : "  ";
    linesOut.push(`${num}:${indent}${line.text || " "}   ;`);
  }

  linesOut.push("/POS");
  const posIds = Object.keys(program.positions)
    .map((k) => Number(k))
    .sort((a, b) => a - b);

  for (const id of posIds) {
    const pos = program.positions[String(id)];
    if (!pos) continue;
    linesOut.push(`P[${id}]{`);
    linesOut.push(`   GP1:`);
    linesOut.push(`\tUF : ${pos.uf}, UT : ${pos.ut},\t\tCONFIG : 'N U T, ${pos.kind === "cartesian" ? pos.turns.join(", ") : "0, 0, 0"}',`);
    if (pos.kind === "cartesian") {
      linesOut.push(`\tX = ${pos.x.toFixed(3).padStart(9, " ")}  mm,\tY = ${pos.y.toFixed(3).padStart(9, " ")}  mm,\tZ = ${pos.z.toFixed(3).padStart(9, " ")}  mm,`);
      linesOut.push(`\tW = ${pos.w.toFixed(3).padStart(9, " ")} deg,\tP = ${pos.p.toFixed(3).padStart(9, " ")} deg,\tR = ${pos.r.toFixed(3).padStart(9, " ")} deg`);
    } else {
      linesOut.push(
        `\tJ1=${pos.joints[0].toFixed(3)} deg, J2=${pos.joints[1].toFixed(3)} deg, J3=${pos.joints[2].toFixed(3)} deg,` +
          ` J4=${pos.joints[3].toFixed(3)} deg, J5=${pos.joints[4].toFixed(3)} deg, J6=${pos.joints[5].toFixed(3)} deg`
      );
    }
    linesOut.push(`};`);
  }

  linesOut.push("/END");
  return linesOut.join("\r\n") + "\r\n";
}

export function parseLsText(text: string): TpProgram {
  const nameMatch = text.match(/^\/PROG\s+(\S+)/m);
  const ownerMatch = text.match(/^\s*OWNER\s*=\s*([^;]+);/m);
  const commentMatch = text.match(/^\s*COMMENT\s*=\s*"([^"]*)";/m);

  const mnStart = text.indexOf("/MN");
  const posStart = text.indexOf("/POS");
  const endStart = text.indexOf("/END");

  const lines: TpLine[] = [];
  if (mnStart !== -1) {
    const mnEnd = posStart !== -1 ? posStart : endStart !== -1 ? endStart : text.length;
    const rawLines = text.slice(mnStart + 3, mnEnd).split(/\r?\n/);
    for (const rawLine of rawLines) {
      const m = rawLine.match(/^\s*(\d+):(.*?);\s*$/);
      if (!m) continue;
      const num = parseInt(m[1], 10);
      const content = m[2].trim();
      const commented = content.startsWith("//");
      const clean = commented ? content.slice(2).trim() : content;
      const mot = clean.match(/^([JLCA])\s+(P|PR)\[(\d+|\.\.\.)\]\s+(\S+)\s+(FINE|CNT\d+)(.*)$/);
      if (mot) {
        let weldAction: WeldAction = null;
        if (/Weld Start|Arc Start/i.test(mot[6])) weldAction = "start";
        if (/Weld End|Arc End/i.test(mot[6])) weldAction = "end";
        const spdRaw = mot[4];
        const spdNum = parseFloat(spdRaw) || 0;
        const spdUnit = spdRaw === "WELD_SPEED" ? "WELD_SPEED" : spdRaw.replace(/^[0-9.]+/, "") || "%";
        lines.push({
          lineNumber: num,
          origLineNumber: null,
          kind: "motion",
          commented,
          motionType: mot[1] as MotionType,
          posType: mot[2] as "P" | "PR",
          posIndex: mot[3] === "..." ? 0 : parseInt(mot[3], 10),
          speed: spdNum,
          speedUnit: spdUnit,
          termType: mot[5].startsWith("CNT") ? "CNT" : "FINE",
          termValue: mot[5].startsWith("CNT") ? parseInt(mot[5].slice(3), 10) : 0,
          weldAction,
          text: content,
        });
        continue;
      }
      lines.push({
        lineNumber: num,
        origLineNumber: null,
        kind: clean ? "other" : "blank",
        commented,
        text: content,
      });
    }
  }

  const positions: Record<string, TpPosition> = {};
  if (posStart !== -1) {
    const posEnd = endStart !== -1 ? endStart : text.length;
    const blocks = text.slice(posStart + 4, posEnd).split(/(?=P\[\d+)/);
    for (const block of blocks) {
      const idMatch = block.match(/^P\[(\d+)/);
      if (!idMatch) continue;
      const pid = parseInt(idMatch[1], 10);
      const xm = block.match(/X\s*=\s*([-0-9.]+)\s*mm/);
      const ym = block.match(/Y\s*=\s*([-0-9.]+)\s*mm/);
      const zm = block.match(/Z\s*=\s*([-0-9.]+)\s*mm/);
      const wm = block.match(/W\s*=\s*([-0-9.]+)\s*deg/);
      const pm = block.match(/P\s*=\s*([-0-9.]+)\s*deg/);
      const rm = block.match(/R\s*=\s*([-0-9.]+)\s*deg/);
      if (xm && ym && zm) {
        positions[String(pid)] = {
          id: pid,
          kind: "cartesian",
          group: 1,
          uf: 1,
          ut: 1,
          x: parseFloat(xm[1]),
          y: parseFloat(ym[1]),
          z: parseFloat(zm[1]),
          w: wm ? parseFloat(wm[1]) : 0,
          p: pm ? parseFloat(pm[1]) : 0,
          r: rm ? parseFloat(rm[1]) : 0,
          turns: [0, 0, 0],
          configByte: 0x31,
          extAxisDeg: null,
        };
      }
    }
  }

  return {
    header: {
      name: nameMatch ? nameMatch[1] : "PROGRAM",
      owner: ownerMatch ? ownerMatch[1].trim() : "MNEDITOR",
      comment: commentMatch ? commentMatch[1] : "",
      progSize: 0,
      created: "",
      modified: "",
      lineCount: lines.length,
      memorySize: 0,
      groupMask: 1,
    },
    lines,
    positions,
    warnings: [],
  };
}
