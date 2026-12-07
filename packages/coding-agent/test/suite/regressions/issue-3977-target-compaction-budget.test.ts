import { afterEach, describe, expect, it } from "vitest";
import { ModelUsabilityBudgetError } from "../../../src/core/extensions/builtin/compaction/model-usability-budget.ts";
import { createHarness, type Harness } from "../harness.ts";

// senpi#3977: admission must charge the candidate's reserve in both directions.
describe("target-model compaction reserve", () => {
	const harnesses: Harness[] = [];
	afterEach(() => {
		while (harnesses.length > 0) harnesses.pop()?.cleanup();
	});

	async function setup(sourceReserve: number, targetReserve: number) {
		const harness = await createHarness({
			models: [
				{ id: "source", contextWindow: 1_000_000, maxTokens: 8_192 },
				{ id: "target", contextWindow: 128_000, maxTokens: 8_192 },
			],
			tools: [],
			settings: {
				compaction: {
					enabled: true,
					reserveScalingEnabled: false,
					speculativeEnabled: false,
					modelOverrides: {
						"faux/source": { reserveTokens: sourceReserve },
						"faux/target": { reserveTokens: targetReserve },
					},
				},
			},
		});
		harnesses.push(harness);
		harness.agent.state.systemPrompt = "x";
		const target = harness.getModel("target");
		if (!target) throw new Error("missing target model fixture");
		return { session: harness.session, target };
	}

	it("admits a target whose reserve fits even though the source's reserve would not", async () => {
		const { session, target } = await setup(750_000, 16_384);

		await session.setModel(target);

		expect(session.model?.id).toBe(target.id);
	});

	it("refuses a target whose larger reserve exceeds its window by the exact shortfall", async () => {
		const { session, target } = await setup(16_384, 120_000);

		let refusal: ModelUsabilityBudgetError | undefined;
		try {
			session.assertModelUsable(target, 0, { admission: "switch", includeSpeculationLead: false });
		} catch (error) {
			if (!(error instanceof ModelUsabilityBudgetError)) throw error;
			refusal = error;
		}
		// One prompt token + 8,192 output + 120,000 target reserve + 8,192 safety - 128,000 window.
		expect(refusal?.projection).toMatchObject({
			model: "faux/target",
			compactionReserveTokens: 120_000,
			shortfallTokens: 8_385,
		});
		expect(session.model?.id).toBe("source");
	});
});
