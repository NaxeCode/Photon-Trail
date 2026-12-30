import { renderToStaticMarkup } from "react-dom/server";
import DemoPage from "@/app/demo/page";

it("identifies Photon Trail and where the sample ledger is saved", () => {
  const html = renderToStaticMarkup(<DemoPage searchParams={{}} />);
  expect(html).toContain("Photon Trail");
  expect(html).toContain("Sample data, saved in this tab");
  expect(html).toContain("Apply import");
});

it("opens receipt CP-276 with both matching Counterform charges ready to review", () => {
  const text = renderToStaticMarkup(<DemoPage searchParams={{ review: "CP-276" }} />)
    .replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
  expect(text).toContain("Receipt CP-276");
  expect(text).toContain("Close call");
  for (const [id, day] of [["NL-103", "Oct 27"], ["NL-104", "Oct 28"]]) {
    expect(text).toContain(`Counterform Press ${id} · ${day} · $54.70`);
    expect(text).toContain(`Confirm ${id}`);
  }
});
