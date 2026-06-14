// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "./interfaces/IERC20.sol";
import {IWETH} from "./interfaces/IWETH.sol";
import {ISwapRouter02} from "./interfaces/ISwapRouter02.sol";
import {ITokenMessenger} from "./interfaces/ITokenMessenger.sol";
import {IQuoterV2} from "./interfaces/IQuoterV2.sol";
import {IPoolManager, IUnlockCallback, PoolKey, SwapParams} from "./interfaces/IPoolManager.sol";
import {IV4Quoter} from "./interfaces/IV4Quoter.sol";

/// @title OxboxTreasury
/// @notice Accumulates USDC from ETH and OXBOX swaps on Base, then bridges to Noble via CCTP V1.
/// OXBOX is swapped on Uniswap V4 (OXBOX/WETH), then WETH -> USDC on Uniswap V3.
contract OxboxTreasury is IUnlockCallback {
    uint32 internal constant NOBLE_DOMAIN = 4;
    uint256 internal constant BPS_DENOMINATOR = 10_000;
    uint160 internal constant MIN_SQRT_PRICE = 4295128739;
    uint160 internal constant MAX_SQRT_PRICE = 1461446703485210103287273052203988822378723970342;

    IERC20 public immutable usdc;
    IERC20 public immutable oxbox;
    IWETH public immutable weth;
    ISwapRouter02 public immutable swapRouter;
    ITokenMessenger public immutable tokenMessenger;
    IQuoterV2 public immutable quoter;
    IPoolManager public immutable poolManager;
    IV4Quoter public immutable v4Quoter;

    bytes32 public immutable nobleMintRecipient;

    uint24 public immutable wethUsdcFee;
  /// @dev Uniswap V4 pool fee tier for OXBOX/WETH (dynamic-fee pools use 0x800000 flag).
    uint24 public immutable oxboxV4Fee;
    int24 public immutable oxboxV4TickSpacing;
    address public immutable oxboxV4Hooks;

    address public owner;
    uint256 public bridgeThreshold;
    uint256 public slippageBps;

    uint256 private _locked;

    event EthDeposited(address indexed sender, uint256 ethIn, uint256 usdcOut);
    event OxboxDeposited(address indexed sender, uint256 oxboxIn, uint256 usdcOut);
    event BridgedToNoble(uint256 amount, bytes32 mintRecipient);
    event BridgeThresholdUpdated(uint256 newThreshold);
    event SlippageBpsUpdated(uint256 newSlippageBps);
    event OwnerTransferred(address indexed previousOwner, address indexed newOwner);

    error Reentrancy();
    error OnlyOwner();
    error ZeroAmount();
    error BelowThreshold();
    error InvalidSlippage();
    error TransferFailed();
    error ApproveFailed();
    error UnauthorizedCallback();
    error SlippageExceeded();
    error AmountOverflow();

    modifier nonReentrant() {
        if (_locked == 1) revert Reentrancy();
        _locked = 1;
        _;
        _locked = 0;
    }

    modifier onlyOwner() {
        if (msg.sender != owner) revert OnlyOwner();
        _;
    }

    constructor(
        address usdc_,
        address oxbox_,
        address weth_,
        address swapRouter_,
        address tokenMessenger_,
        address quoter_,
        address poolManager_,
        address v4Quoter_,
        bytes32 nobleMintRecipient_,
        uint256 bridgeThreshold_,
        uint256 slippageBps_,
        uint24 wethUsdcFee_,
        uint24 oxboxV4Fee_,
        int24 oxboxV4TickSpacing_,
        address oxboxV4Hooks_
    ) {
        usdc = IERC20(usdc_);
        oxbox = IERC20(oxbox_);
        weth = IWETH(weth_);
        swapRouter = ISwapRouter02(swapRouter_);
        tokenMessenger = ITokenMessenger(tokenMessenger_);
        quoter = IQuoterV2(quoter_);
        poolManager = IPoolManager(poolManager_);
        v4Quoter = IV4Quoter(v4Quoter_);
        nobleMintRecipient = nobleMintRecipient_;
        bridgeThreshold = bridgeThreshold_;
        if (slippageBps_ > BPS_DENOMINATOR) revert InvalidSlippage();
        slippageBps = slippageBps_;
        wethUsdcFee = wethUsdcFee_;
        oxboxV4Fee = oxboxV4Fee_;
        oxboxV4TickSpacing = oxboxV4TickSpacing_;
        oxboxV4Hooks = oxboxV4Hooks_;
        owner = msg.sender;
    }

    function depositEth() external payable nonReentrant {
        if (msg.value == 0) revert ZeroAmount();

        weth.deposit{value: msg.value}();
        _safeApprove(IERC20(address(weth)), address(swapRouter), msg.value);

        uint256 minOut = _quoteMinOutSingle(address(weth), address(usdc), wethUsdcFee, msg.value);

        uint256 usdcOut = swapRouter.exactInputSingle(
            ISwapRouter02.ExactInputSingleParams({
                tokenIn: address(weth),
                tokenOut: address(usdc),
                fee: wethUsdcFee,
                recipient: address(this),
                amountIn: msg.value,
                amountOutMinimum: minOut,
                sqrtPriceLimitX96: 0
            })
        );

        emit EthDeposited(msg.sender, msg.value, usdcOut);
        _maybeSweep();
    }

    function depositOxbox(uint256 amount) external nonReentrant {
        if (amount == 0) revert ZeroAmount();

        _safeTransferFrom(oxbox, msg.sender, address(this), amount);

        uint256 minWeth = _quoteMinOutOxboxWethV4(amount);
        uint256 wethOut = _swapOxboxToWethV4(amount, minWeth);

        _safeApprove(IERC20(address(weth)), address(swapRouter), wethOut);
        uint256 minUsdc = _quoteMinOutSingle(address(weth), address(usdc), wethUsdcFee, wethOut);
        uint256 usdcOut = swapRouter.exactInputSingle(
            ISwapRouter02.ExactInputSingleParams({
                tokenIn: address(weth),
                tokenOut: address(usdc),
                fee: wethUsdcFee,
                recipient: address(this),
                amountIn: wethOut,
                amountOutMinimum: minUsdc,
                sqrtPriceLimitX96: 0
            })
        );

        emit OxboxDeposited(msg.sender, amount, usdcOut);
        _maybeSweep();
    }

    function unlockCallback(bytes calldata data) external returns (bytes memory) {
        if (msg.sender != address(poolManager)) revert UnauthorizedCallback();

        (uint256 amountIn, uint256 minWethOut) = abi.decode(data, (uint256, uint256));

        PoolKey memory key = PoolKey({
            currency0: address(oxbox),
            currency1: address(weth),
            fee: oxboxV4Fee,
            tickSpacing: oxboxV4TickSpacing,
            hooks: oxboxV4Hooks
        });

        int256 delta = poolManager.swap(
            key,
            SwapParams({
                zeroForOne: true,
                amountSpecified: -_fitsInt256(amountIn),
                sqrtPriceLimitX96: MIN_SQRT_PRICE + 1
            }),
            ""
        );

        int128 amount0Delta = _deltaAmount0(delta);
        int128 amount1Delta = _deltaAmount1(delta);
        uint256 oxboxPaid = _negativeDeltaToUint(amount0Delta);
        uint256 wethReceived = _positiveDeltaToUint(amount1Delta);
        if (wethReceived < minWethOut) revert SlippageExceeded();

        poolManager.sync(address(oxbox));
        if (!oxbox.transfer(address(poolManager), oxboxPaid)) revert TransferFailed();
        poolManager.settle();

        poolManager.take(address(weth), address(this), wethReceived);

        return abi.encode(wethReceived);
    }

    /// @notice Permissionless bridge when accumulated USDC meets the threshold.
    function sweep() external nonReentrant {
        _sweep();
    }

    function setBridgeThreshold(uint256 newThreshold) external onlyOwner {
        bridgeThreshold = newThreshold;
        emit BridgeThresholdUpdated(newThreshold);
    }

    function setSlippageBps(uint256 newSlippageBps) external onlyOwner {
        if (newSlippageBps > BPS_DENOMINATOR) revert InvalidSlippage();
        slippageBps = newSlippageBps;
        emit SlippageBpsUpdated(newSlippageBps);
    }

    function transferOwnership(address newOwner) external onlyOwner {
        owner = newOwner;
        emit OwnerTransferred(msg.sender, newOwner);
    }

    function _swapOxboxToWethV4(uint256 amountIn, uint256 minWethOut) internal returns (uint256 wethOut) {
        bytes memory result = poolManager.unlock(abi.encode(amountIn, minWethOut));
        wethOut = abi.decode(result, (uint256));
    }

    function _maybeSweep() internal {
        if (usdc.balanceOf(address(this)) >= bridgeThreshold) {
            _sweep();
        }
    }

    function _sweep() internal {
        uint256 balance = usdc.balanceOf(address(this));
        if (balance < bridgeThreshold) revert BelowThreshold();

        _safeApprove(usdc, address(tokenMessenger), balance);
        tokenMessenger.depositForBurn(balance, NOBLE_DOMAIN, nobleMintRecipient, address(usdc));

        emit BridgedToNoble(balance, nobleMintRecipient);
    }

    function _quoteMinOutSingle(address tokenIn, address tokenOut, uint24 fee, uint256 amountIn) internal returns (uint256) {
        try quoter.quoteExactInputSingle(tokenIn, tokenOut, amountIn, fee, 0) returns (uint256 amountOut, uint160, uint32, uint256) {
            return amountOut * (BPS_DENOMINATOR - slippageBps) / BPS_DENOMINATOR;
        } catch {
            return 0;
        }
    }

    function _quoteMinOutOxboxWethV4(uint256 amountIn) internal returns (uint256) {
        PoolKey memory key = PoolKey({
            currency0: address(oxbox),
            currency1: address(weth),
            fee: oxboxV4Fee,
            tickSpacing: oxboxV4TickSpacing,
            hooks: oxboxV4Hooks
        });

        try
            v4Quoter.quoteExactInputSingle(
                IV4Quoter.QuoteExactSingleParams({
                    poolKey: key,
                    zeroForOne: true,
                    exactAmount: _fitsUint128(amountIn),
                    hookData: ""
                })
            )
        returns (uint256 amountOut, uint256) {
            return amountOut * (BPS_DENOMINATOR - slippageBps) / BPS_DENOMINATOR;
        } catch {
            return 0;
        }
    }

    function _deltaAmount0(int256 delta) internal pure returns (int128 amount0) {
        assembly ("memory-safe") {
            amount0 := sar(128, delta)
        }
    }

    function _deltaAmount1(int256 delta) internal pure returns (int128 amount1) {
        assembly ("memory-safe") {
            amount1 := signextend(15, delta)
        }
    }

    function _fitsInt256(uint256 value) internal pure returns (int256) {
        if (value > uint256(type(int256).max)) revert AmountOverflow();
        // forge-lint: disable-next-line(unsafe-typecast)
        return int256(value);
    }

    function _fitsUint128(uint256 value) internal pure returns (uint128) {
        if (value > type(uint128).max) revert AmountOverflow();
        // forge-lint: disable-next-line(unsafe-typecast)
        return uint128(value);
    }

    function _positiveDeltaToUint(int128 delta) internal pure returns (uint256) {
        if (delta <= 0) revert ZeroAmount();
        // forge-lint: disable-next-line(unsafe-typecast)
        return uint256(int256(delta));
    }

    function _negativeDeltaToUint(int128 delta) internal pure returns (uint256) {
        if (delta >= 0) revert ZeroAmount();
        // forge-lint: disable-next-line(unsafe-typecast)
        return uint256(-int256(delta));
    }

    function _safeTransferFrom(IERC20 token, address from, address to, uint256 amount) internal {
        if (!token.transferFrom(from, to, amount)) revert TransferFailed();
    }

    function _safeApprove(IERC20 token, address spender, uint256 amount) internal {
        if (!token.approve(spender, amount)) revert ApproveFailed();
    }
}
