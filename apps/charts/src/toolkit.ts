/** Shared chart tool factory over kit v0.3's CliTool + zod schema. */
import * as z from "zod";
import type { CliTool } from "vulcanus-kit";

const SAVES = " Saves an interactive HTML file; set `png` to true to also get a PNG image.";

/** The three arguments every chart tool takes, exactly like Python's ChartArgs. */
export function baseArgs() {
  return z.object({
    dataset: z.string().describe("Path to the CSV dataset the chart is built from."),
    out: z.string().describe("Path where the chart files are saved, without file extension, e.g. /tmp/sales_chart."),
    title: z.string().describe("Title of the chart."),
    png: z
      .boolean()
      .default(false)
      .describe("Also save a static PNG image next to the HTML. Set it when you need to look at the chart yourself or the user wants an image file."),
  });
}

export function chartResultSchema() {
  return z.object({
    html_path: z.string().describe("The path where the html of the chart is saved, this is for rendering on ui so no need to read it if you are going to analyze"),
    image_path: z.string().nullable().describe("The path where the image of the chart was saved, when png was requested"),
  });
}

export function makeTool<TExt extends z.ZodRawShape>(
  name: string,
  description: string,
  ext: TExt,
  run: (args: { dataset: string; out: string; title: string; png: boolean } & { [K in keyof TExt]: TExt[K] extends z.ZodTypeAny ? z.infer<TExt[K]> : never }) => Promise<{ htmlPath: string; imagePath: string | null }>,
): CliTool<any, any> {
  const schema = baseArgs().extend(ext);
  return {
    name,
    description: description + SAVES,
    argsSchema: schema as never,
    resultSchema: chartResultSchema() as never,
    run: async (args: any) => {
      // defaults and validation, exactly like the CLI's safeParse boundary
      const parsed = schema.parse(args);
      const { htmlPath, imagePath } = await run(parsed as any);
      return { html_path: htmlPath, image_path: imagePath };
    },
  };
}
