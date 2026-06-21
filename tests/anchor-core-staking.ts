import * as anchor from "@coral-xyz/anchor";
import { Program } from "@coral-xyz/anchor";
import { AnchorCoreStaking } from "../target/types/anchor_core_staking";
import { SystemProgram } from "@solana/web3.js";
import {
  MPL_CORE_PROGRAM_ID,
  fetchCollection,
} from "@metaplex-foundation/mpl-core";
import { createUmi } from "@metaplex-foundation/umi-bundle-defaults";
import { publicKey as umiPublicKey } from "@metaplex-foundation/umi";
import {
  ASSOCIATED_TOKEN_PROGRAM_ID,
  getAssociatedTokenAddressSync,
  TOKEN_PROGRAM_ID,
} from "@solana/spl-token";

const MILLISECONDS_PER_DAY = 86400000;
const REWARDS_BPS = 10000;
const FREEZE_PERIOD_IN_DAYS = 7;
const CLAIM_TIME_TRAVEL_IN_DAYS = 3;
const FINAL_TIME_TRAVEL_IN_DAYS = 8; // cumulative, used for unstake (>= freeze period)

describe("anchor-core-staking", () => {
  // Configure the client to use the local cluster.
  const provider = anchor.AnchorProvider.env();
  anchor.setProvider(provider);

  const program = anchor.workspace
    .anchorCoreStaking as Program<AnchorCoreStaking>;

  // Umi instance for reading Core plugin data (collection attributes)
  const umi = createUmi(provider.connection.rpcEndpoint);

  // Generate a keypair for the collection
  const collectionKeypair = anchor.web3.Keypair.generate();

  // Find the update authority for the collection (PDA)
  const updateAuthority = anchor.web3.PublicKey.findProgramAddressSync(
    [Buffer.from("update_authority"), collectionKeypair.publicKey.toBuffer()],
    program.programId
  )[0];

  // Generate a keypair for the nft asset
  const nftKeypair = anchor.web3.Keypair.generate();

  // Find the config account (PDA)
  const config = anchor.web3.PublicKey.findProgramAddressSync(
    [Buffer.from("config"), collectionKeypair.publicKey.toBuffer()],
    program.programId
  )[0];

  // Find the rewards mint account (PDA)
  const rewardsMint = anchor.web3.PublicKey.findProgramAddressSync(
    [Buffer.from("rewards_mint"), config.toBuffer()],
    program.programId
  )[0];

  // Helper function to advance time with Surfpool
  async function advanceTime(params: {
    absoluteEpoch?: number;
    absoluteSlot?: number;
    absoluteTimestamp?: number;
  }): Promise<void> {
    const rpcResponse = await fetch(provider.connection.rpcEndpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "surfnet_timeTravel",
        params: [params],
      }),
    });

    const result = (await rpcResponse.json()) as { error?: any; result?: any };
    if (result.error) {
      throw new Error(`Time travel failed: ${JSON.stringify(result.error)}`);
    }

    await new Promise((resolve) => setTimeout(resolve, 1000));
  }

  // Helper to read an attribute value off the collection's Attributes plugin
  async function getCollectionAttribute(
    key: string
  ): Promise<string | undefined> {
    const collection = await fetchCollection(
      umi,
      umiPublicKey(collectionKeypair.publicKey.toBase58())
    );
    const attributesPlugin = collection.attributes;
    if (!attributesPlugin) return undefined;
    const attribute = attributesPlugin.attributeList.find((a) => a.key === key);
    return attribute?.value;
  }

  // Helper to read an attribute value off the asset's Attributes plugin
  async function getAssetAttribute(key: string): Promise<string | undefined> {
    const { fetchAsset } = await import("@metaplex-foundation/mpl-core");
    const asset = await fetchAsset(
      umi,
      umiPublicKey(nftKeypair.publicKey.toBase58())
    );
    const attributesPlugin = asset.attributes;
    if (!attributesPlugin) return undefined;
    const attribute = attributesPlugin.attributeList.find((a) => a.key === key);
    return attribute?.value;
  }

  it("Create a collection", async () => {
    const collectionName = "Test Collection";
    const collectionUri = "https://example.com/collection";
    const tx = await program.methods
      .createCollection(collectionName, collectionUri)
      .accountsPartial({
        payer: provider.wallet.publicKey,
        collection: collectionKeypair.publicKey,
        updateAuthority,
        systemProgram: SystemProgram.programId,
        mplCoreProgram: MPL_CORE_PROGRAM_ID,
      })
      .signers([collectionKeypair])
      .rpc();
    console.log("\nYour transaction signature", tx);
    console.log("Collection address", collectionKeypair.publicKey.toBase58());
  });

  it("Mint an NFT", async () => {
    const nftName = "Test NFT";
    const nftUri = "https://example.com/nft";
    const tx = await program.methods
      .mintAsset(nftName, nftUri)
      .accountsPartial({
        user: provider.wallet.publicKey,
        asset: nftKeypair.publicKey,
        collection: collectionKeypair.publicKey,
        updateAuthority,
        systemProgram: SystemProgram.programId,
        mplCoreProgram: MPL_CORE_PROGRAM_ID,
      })
      .signers([nftKeypair])
      .rpc();
    console.log("\nYour transaction signature", tx);
    console.log("NFT address", nftKeypair.publicKey.toBase58());
  });

  it("Initialize Config", async () => {
    const tx = await program.methods
      .initialize(REWARDS_BPS, FREEZE_PERIOD_IN_DAYS)
      .accountsPartial({
        admin: provider.wallet.publicKey,
        collection: collectionKeypair.publicKey,
        updateAuthority,
        config,
        rewardsMint,
        systemProgram: SystemProgram.programId,
        tokenProgram: TOKEN_PROGRAM_ID,
      })
      .rpc();
    console.log("\nYour transaction signature", tx);
    console.log("Config address", config.toBase58());
    console.log("Rewards BPS", REWARDS_BPS);
    console.log("Freeze period in days", FREEZE_PERIOD_IN_DAYS);
    console.log("Rewards mint address", rewardsMint.toBase58());
  });

  it("Stake an NFT", async () => {
    const tx = await program.methods
      .stake()
      .accountsPartial({
        owner: provider.wallet.publicKey,
        updateAuthority,
        config,
        asset: nftKeypair.publicKey,
        collection: collectionKeypair.publicKey,
        systemProgram: SystemProgram.programId,
        mplCoreProgram: MPL_CORE_PROGRAM_ID,
      })
      .rpc();
    console.log("\nYour transaction signature", tx);
  });

  it("Collection staked_count is incremented after staking", async () => {
    const stakedCount = await getCollectionAttribute("staked_count");
    console.log("\nCollection staked_count", stakedCount);
    if (stakedCount !== "1") {
      throw new Error(`Expected staked_count to be "1", got "${stakedCount}"`);
    }
  });

  it("Try to unstake an NFT before the freeze period ends", async () => {
    // Get the user rewards ATA account
    const userRewardsAta = getAssociatedTokenAddressSync(
      rewardsMint,
      provider.wallet.publicKey,
      false,
      TOKEN_PROGRAM_ID,
      ASSOCIATED_TOKEN_PROGRAM_ID
    );
    try {
      const tx = await program.methods
        .unstake()
        .accountsPartial({
          owner: provider.wallet.publicKey,
          updateAuthority,
          config,
          rewardsMint,
          userRewardsAta,
          asset: nftKeypair.publicKey,
          collection: collectionKeypair.publicKey,
          mplCoreProgram: MPL_CORE_PROGRAM_ID,
          systemProgram: SystemProgram.programId,
          tokenProgram: TOKEN_PROGRAM_ID,
          associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
        })
        .rpc();
      throw new Error(
        `Unstake should have failed before freeze period elapsed, but succeeded with tx: ${tx}`
      );
    } catch (err) {
      if (
        err instanceof anchor.AnchorError &&
        err.error.errorCode.code === "FreezePeriodNotElapsed"
      ) {
        console.log("\nUnstake failed as expected:", err.error.errorMessage);
      } else {
        throw err;
      }
    }
  });

  it("Time travel forward (partial period)", async () => {
    const currentTimestamp = Date.now();
    await advanceTime({
      absoluteTimestamp:
        currentTimestamp + CLAIM_TIME_TRAVEL_IN_DAYS * MILLISECONDS_PER_DAY,
    });
    console.log("\nTime traveled in days", CLAIM_TIME_TRAVEL_IN_DAYS);
  });

  it("Claim rewards without unstaking", async () => {
    const userRewardsAta = getAssociatedTokenAddressSync(
      rewardsMint,
      provider.wallet.publicKey,
      false,
      TOKEN_PROGRAM_ID,
      ASSOCIATED_TOKEN_PROGRAM_ID
    );

    const tx = await program.methods
      .claimRewards()
      .accountsPartial({
        owner: provider.wallet.publicKey,
        updateAuthority,
        config,
        rewardsMint,
        userRewardsAta,
        asset: nftKeypair.publicKey,
        collection: collectionKeypair.publicKey,
        mplCoreProgram: MPL_CORE_PROGRAM_ID,
        systemProgram: SystemProgram.programId,
        tokenProgram: TOKEN_PROGRAM_ID,
        associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
      })
      .rpc();
    console.log("\nYour transaction signature", tx);

    const balanceAfterClaim = (
      await provider.connection.getTokenAccountBalance(userRewardsAta)
    ).value.uiAmount;
    console.log("User rewards balance after claim", balanceAfterClaim);

    // ~CLAIM_TIME_TRAVEL_IN_DAYS days worth of rewards at REWARDS_BPS
    const expected = (CLAIM_TIME_TRAVEL_IN_DAYS * REWARDS_BPS) / 10000;
    if (balanceAfterClaim !== expected) {
      throw new Error(
        `Expected ~${expected} rewards after claim, got ${balanceAfterClaim}`
      );
    }
  });

  it("Asset remains staked and staked_at is untouched after claim", async () => {
    const staked = await getAssetAttribute("staked");
    const stakedAt = await getAssetAttribute("staked_at");
    const lastClaimAt = await getAssetAttribute("last_claim_at");

    console.log(
      "\nstaked:",
      staked,
      "| staked_at:",
      stakedAt,
      "| last_claim_at:",
      lastClaimAt
    );

    if (staked !== "true") {
      throw new Error(
        `Expected asset to remain staked, got staked="${staked}"`
      );
    }
    if (stakedAt === "0" || stakedAt === undefined) {
      throw new Error(
        `Expected staked_at to remain set (freeze period reference), got "${stakedAt}"`
      );
    }
    // last_claim_at should have advanced past staked_at
    if (lastClaimAt === stakedAt) {
      throw new Error(
        `Expected last_claim_at to advance past staked_at after claim`
      );
    }
  });

  it("Claiming again immediately yields nothing to claim", async () => {
    const userRewardsAta = getAssociatedTokenAddressSync(
      rewardsMint,
      provider.wallet.publicKey,
      false,
      TOKEN_PROGRAM_ID,
      ASSOCIATED_TOKEN_PROGRAM_ID
    );
    try {
      const tx = await program.methods
        .claimRewards()
        .accountsPartial({
          owner: provider.wallet.publicKey,
          updateAuthority,
          config,
          rewardsMint,
          userRewardsAta,
          asset: nftKeypair.publicKey,
          collection: collectionKeypair.publicKey,
          mplCoreProgram: MPL_CORE_PROGRAM_ID,
          systemProgram: SystemProgram.programId,
          tokenProgram: TOKEN_PROGRAM_ID,
          associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
        })
        .rpc();
      throw new Error(
        `claim_rewards should have failed with NothingToClaim, but succeeded with tx: ${tx}`
      );
    } catch (err) {
      if (
        err instanceof anchor.AnchorError &&
        err.error.errorCode.code === "NothingToClaim"
      ) {
        console.log(
          "\nclaim_rewards failed as expected:",
          err.error.errorMessage
        );
      } else {
        throw err;
      }
    }
  });

  it("Time travel to satisfy the freeze period", async () => {
    // Travel the REMAINING days needed to reach FINAL_TIME_TRAVEL_IN_DAYS total from genesis
    const remainingDays = FINAL_TIME_TRAVEL_IN_DAYS - CLAIM_TIME_TRAVEL_IN_DAYS;
    const currentTimestamp = Date.now();
    await advanceTime({
      absoluteTimestamp:
        currentTimestamp + remainingDays * MILLISECONDS_PER_DAY,
    });
    console.log("\nTime traveled an additional", remainingDays, "days");
  });

  it("Unstake an NFT", async () => {
    // Get the user rewards ATA account
    const userRewardsAta = getAssociatedTokenAddressSync(
      rewardsMint,
      provider.wallet.publicKey,
      false,
      TOKEN_PROGRAM_ID,
      ASSOCIATED_TOKEN_PROGRAM_ID
    );

    const balanceBeforeUnstake = (
      await provider.connection.getTokenAccountBalance(userRewardsAta)
    ).value.uiAmount;

    const tx = await program.methods
      .unstake()
      .accountsPartial({
        owner: provider.wallet.publicKey,
        updateAuthority,
        config,
        rewardsMint,
        userRewardsAta,
        asset: nftKeypair.publicKey,
        collection: collectionKeypair.publicKey,
        mplCoreProgram: MPL_CORE_PROGRAM_ID,
        systemProgram: SystemProgram.programId,
        tokenProgram: TOKEN_PROGRAM_ID,
        associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
      })
      .rpc();
    console.log("\nYour transaction signature", tx);

    const balanceAfterUnstake = (
      await provider.connection.getTokenAccountBalance(userRewardsAta)
    ).value.uiAmount;
    console.log("User rewards balance", balanceAfterUnstake);

    // Reward on unstake should only cover days SINCE last claim, not the full staking period
    const expectedUnstakeReward =
      ((FINAL_TIME_TRAVEL_IN_DAYS - CLAIM_TIME_TRAVEL_IN_DAYS) * REWARDS_BPS) /
      10000;
    const actualUnstakeReward = balanceAfterUnstake! - balanceBeforeUnstake!;

    if (actualUnstakeReward !== expectedUnstakeReward) {
      throw new Error(
        `Expected unstake reward of ~${expectedUnstakeReward}, got ${actualUnstakeReward}`
      );
    }
  });

  it("Asset attributes are reset after unstake", async () => {
    const staked = await getAssetAttribute("staked");
    const stakedAt = await getAssetAttribute("staked_at");
    const lastClaimAt = await getAssetAttribute("last_claim_at");

    console.log(
      "\nstaked:",
      staked,
      "| staked_at:",
      stakedAt,
      "| last_claim_at:",
      lastClaimAt
    );

    if (staked !== "false" || stakedAt !== "0" || lastClaimAt !== "0") {
      throw new Error(
        `Expected all staking attributes to be reset, got staked="${staked}" staked_at="${stakedAt}" last_claim_at="${lastClaimAt}"`
      );
    }
  });

  it("Collection staked_count is decremented after unstaking", async () => {
    const stakedCount = await getCollectionAttribute("staked_count");
    console.log("\nCollection staked_count", stakedCount);
    if (stakedCount !== "0") {
      throw new Error(`Expected staked_count to be "0", got "${stakedCount}"`);
    }
  });
});
