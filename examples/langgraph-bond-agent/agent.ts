import { StateGraph, END, START, Annotation } from '@langchain/langgraph';
import { ChatOpenAI } from '@langchain/openai';
import { HumanMessage, AIMessage, ToolMessage, BaseMessage } from '@langchain/core/messages';
import { z } from 'zod';

/** State shape for the Bond v2 buyer agent graph */
export interface BondAgentState {
  messages: BaseMessage[];
  sellerUrl: string;
  jobInput: string;
  dealAddress: string | null;
  currentToolCall: string | null;
  observed: string[];
  balances: { before: bigint; current: bigint; net: bigint };
  isMissedDelivery: boolean;
  completed: boolean;
  error: string | null;
}

/** Create the LangGraph agent for Bond v2 buying */
export function createBondAgent(
  model: ChatOpenAI,
  tools: Record<string, any>,
  sellerUrl: string,
  jobInput: string,
  isMissedDelivery: boolean,
  initialBalance: bigint
) {
  const toolNames = Object.keys(tools);

  /** Agent node: decides which tool to call */
  async function agentNode(state: BondAgentState): Promise<Partial<BondAgentState>> {
    const systemPrompt = `You are a buyer using Agent402 Bond v2 on a local test fork.

Available tools: ${toolNames.join(', ')}

Your task: Buy exactly one job from ${sellerUrl} using the exact input "${jobInput}".

Rules:
- Make one tool call at a time
- Use the exact deal address returned by the seller
- Inspect the quote before purchase
- ${isMissedDelivery ? 'The seller will not deliver. After the harness advances the clock, call bond_v2_settle to claim your deposit plus the seller bond.' : 'Wait for delivery, verify the result against the on-chain hash, then accept and settle.'}
- Accept work only when it has been verified
- Complete settlement, then report your starting and final USDC and net change

Current balance: ${Number(initialBalance) / 1e6} USDC
Deal address: ${state.dealAddress || 'not opened yet'}`;

    const messages = [
      { role: 'system', content: systemPrompt },
      ...state.messages,
    ];

    const response = await model.bindTools(Object.values(tools)).invoke(messages);

    let currentToolCall: string | null = null;
    if (response.tool_calls && response.tool_calls.length > 0) {
      currentToolCall = response.tool_calls[0].name;
    }

    return {
      messages: [response],
      currentToolCall,
    };
  }

  /** Tool execution node with validation and balance tracking */
  async function toolNode(state: BondAgentState): Promise<Partial<BondAgentState>> {
    const lastMessage = state.messages[state.messages.length - 1] as AIMessage;
    if (!lastMessage.tool_calls || lastMessage.tool_calls.length === 0) {
      return { error: 'No tool calls found' };
    }

    const toolCall = lastMessage.tool_calls[0];
    const toolName = toolCall.name;
    const toolArgs = toolCall.args;
    const toolCallId = toolCall.id ?? '';

    // Validate arguments
    if (toolName === 'bond_v2_quote' || toolName === 'bond_v2_start') {
      if (toolArgs.url !== state.sellerUrl) {
        return {
          messages: [
            new ToolMessage({
              content: JSON.stringify({ error: `url must be ${state.sellerUrl}`, seller: state.sellerUrl, input: state.jobInput, deal: state.dealAddress }),
              tool_call_id: toolCallId,
            }),
          ],
          error: 'Invalid url argument',
        };
      }
    }

    if (toolName === 'bond_v2_start' && toolArgs.input !== state.jobInput) {
      return {
        messages: [
          new ToolMessage({
            content: JSON.stringify({ error: `input must be "${state.jobInput}"`, seller: state.sellerUrl, input: state.jobInput, deal: state.dealAddress }),
            tool_call_id: toolCallId,
          }),
        ],
        error: 'Invalid input argument',
      };
    }

    if ((toolName === 'bond_v2_result' || toolName === 'bond_v2_accept' || toolName === 'bond_v2_settle') && toolArgs.deal !== state.dealAddress) {
      return {
        messages: [
          new ToolMessage({
            content: JSON.stringify({ error: `deal must be ${state.dealAddress}`, seller: state.sellerUrl, input: state.jobInput, deal: state.dealAddress }),
            tool_call_id: toolCallId,
          }),
        ],
        error: 'Invalid deal argument',
      };
    }

    console.log(`\n[Model] Calling ${toolName} with:`, JSON.stringify(toolArgs, null, 2));

    const tool = tools[toolName];
    if (!tool) {
      return {
        messages: [
          new ToolMessage({
            content: JSON.stringify({ error: `Unknown tool: ${toolName}` }),
            tool_call_id: toolCallId,
          }),
        ],
        error: `Unknown tool: ${toolName}`,
      };
    }

    try {
      const result = await tool.invoke(toolArgs);
      console.log(`[MCP] Result:`, JSON.stringify(result, null, 2));

      // Track observed tool results
      const observed = [...state.observed];
      if (typeof result === 'object' && result !== null && 'result' in result) {
        observed.push(`${toolName}:${(result as any).result}`);
      }

      // Update deal address on successful start
      let dealAddress = state.dealAddress;
      if (toolName === 'bond_v2_start' && typeof result === 'object' && result !== null && (result as any).result === 'opened') {
        dealAddress = (result as any).deal;
      }

      // Track balance changes
      let currentBalance = state.balances.current;
      let netBalance = state.balances.net;
      if (typeof result === 'object' && result !== null && 'buyerUSDC' in result) {
        currentBalance = BigInt(Math.round(Number((result as any).buyerUSDC) * 1e6));
        netBalance = BigInt(Math.round(Number((result as any).netUSDC) * 1e6));
      }

      // Check completion
      let completed = state.completed;
      if (toolName === 'bond_v2_settle' && typeof result === 'object' && result !== null && (result as any).result === 'done') {
        completed = true;
      }

      return {
        messages: [
          new ToolMessage({
            content: JSON.stringify(result),
            tool_call_id: toolCallId,
          }),
        ],
        dealAddress,
        observed,
        balances: { ...state.balances, current: currentBalance, net: netBalance },
        completed,
      };
    } catch (error) {
      return {
        messages: [
          new ToolMessage({
            content: JSON.stringify({ error: (error as Error).message }),
            tool_call_id: toolCallId,
          }),
        ],
        error: (error as Error).message,
      };
    }
  }

  /** Check if we should continue or end */
  function shouldContinue(state: BondAgentState): string {
    if (state.error) return END;
    if (state.completed) return END;
    const lastMessage = state.messages[state.messages.length - 1];
    if (lastMessage instanceof AIMessage && lastMessage.tool_calls && lastMessage.tool_calls.length > 0) {
      return 'tools';
    }
    return END;
  }

  // Define state annotations with reducers
  const StateAnnotation = Annotation.Root({
    messages: Annotation<BaseMessage[]>({
      default: () => [],
      reducer: (left, right) => [...left, ...right],
    }),
    sellerUrl: Annotation<string>({ default: () => '', reducer: (_, right) => right }),
    jobInput: Annotation<string>({ default: () => '', reducer: (_, right) => right }),
    dealAddress: Annotation<string | null>({ default: () => null, reducer: (_, right) => right }),
    currentToolCall: Annotation<string | null>({ default: () => null, reducer: (_, right) => right }),
    observed: Annotation<string[]>({ default: () => [], reducer: (left, right) => [...left, ...right] }),
    balances: Annotation<{ before: bigint; current: bigint; net: bigint }>({
      default: () => ({ before: 0n, current: 0n, net: 0n }),
      reducer: (_, right) => right,
    }),
    isMissedDelivery: Annotation<boolean>({ default: () => false, reducer: (_, right) => right }),
    completed: Annotation<boolean>({ default: () => false, reducer: (_, right) => right }),
    error: Annotation<string | null>({ default: () => null, reducer: (_, right) => right }),
  });

  // Build the graph
  type NodeNames = 'agent' | 'tools';
  const workflow = new StateGraph(StateAnnotation) as StateGraph<typeof StateAnnotation, any, any, NodeNames>;

  workflow.addNode('agent', agentNode);
  workflow.addNode('tools', toolNode);

  workflow.addEdge(START, 'agent');
  workflow.addConditionalEdges('agent', shouldContinue, { tools: 'tools', [END]: END });
  workflow.addEdge('tools', 'agent');

  return workflow.compile();
}

/** Schema for the MCP tools we expose to the model */
export const bondV2ToolSchemas = {
  bond_v2_quote: {
    name: 'bond_v2_quote',
    description: 'Read the job terms and the price offered by the seller.',
    schema: z.object({
      url: z.string().url().describe('Seller base URL exactly as shown.'),
    }),
  },
  bond_v2_start: {
    name: 'bond_v2_start',
    description: 'Open the quoted job. Returns its deal address.',
    schema: z.object({
      url: z.string().url().describe('Seller base URL exactly as shown.'),
      input: z.string().describe('The job input exactly as specified.'),
    }),
  },
  bond_v2_result: {
    name: 'bond_v2_result',
    description: 'Fetch the work and verify the committed on-chain hash for this deal.',
    schema: z.object({
      url: z.string().url().describe('Seller base URL exactly as shown.'),
      deal: z.string().describe('Deal address from bond_v2_start.'),
    }),
  },
  bond_v2_accept: {
    name: 'bond_v2_accept',
    description: 'Accept the verified work and pay the balance of the price on this fork.',
    schema: z.object({
      url: z.string().url().describe('Seller base URL exactly as shown.'),
      deal: z.string().describe('Deal address from bond_v2_start.'),
    }),
  },
  bond_v2_settle: {
    name: 'bond_v2_settle',
    description: 'Settle the defaulted or accepted deal, claim its balances and close it.',
    schema: z.object({
      deal: z.string().describe('Deal address from bond_v2_start.'),
    }),
  },
};

export type BondV2ToolName = keyof typeof bondV2ToolSchemas;