import * as vscode from 'vscode';
import { BranchInfo, CommitInfo, GitService } from './gitService';
import { FileTreeProvider } from './fileTreeProvider';

export class BranchNode extends vscode.TreeItem {
  constructor(
    public readonly branch: BranchInfo,
    public readonly gitService: GitService
  ) {
    super(
      branch.remote ? branch.name.replace(/^origin\//, '') : branch.name,
      vscode.TreeItemCollapsibleState.Collapsed
    );
    this.id = `branch-${branch.name}`;
    this.description = branch.lastCommitDate;
    this.tooltip = `${branch.name}\nLast: ${branch.lastCommitMessage}\nBy: ${branch.lastCommitAuthor}\nOn: ${branch.lastCommitDate}`;
    this.contextValue = 'branch';

    if (branch.remote) {
      this.iconPath = new vscode.ThemeIcon('cloud');
      this.description = `origin • ${this.description}`;
    } else if (branch.current) {
      this.iconPath = new vscode.ThemeIcon('git-branch', new vscode.ThemeColor('terminal.ansiGreen'));
      this.description += ' ✓';
    } else {
      this.iconPath = new vscode.ThemeIcon('git-branch');
    }
  }
}

export class BranchReviewNode extends vscode.TreeItem {
  constructor(
    public readonly branchName: string,
    public readonly commits: CommitInfo[],
    public readonly fileProvider: FileTreeProvider
  ) {
    super('Review All Changes', vscode.TreeItemCollapsibleState.None);
    this.id = `review-${branchName}`;
    this.iconPath = new vscode.ThemeIcon('eye');
    this.description = `${commits.length} commits`;
    this.tooltip = 'View all files changed across all commits in this branch';
    this.contextValue = 'branchReview';
    this.command = {
      command: 'commitReview.reviewBranchChanges',
      title: 'Review All Changes',
      arguments: [this]
    };
  }
}

export class CommitNode extends vscode.TreeItem {
  constructor(
    public readonly commit: CommitInfo,
    public readonly fileProvider: FileTreeProvider,
    public readonly commits: CommitInfo[],
    public readonly branchName: string
  ) {
    super(
      `${commit.shortHash} - ${commit.message.split('\n')[0]}`,
      vscode.TreeItemCollapsibleState.None
    );
    this.id = `commit-${commit.hash}`;
    this.description = commit.author;
    this.tooltip = `${commit.hash}\n${commit.message}\n${commit.author}\n${commit.date}`;
    this.contextValue = 'commit';

    if (commit.isMerge) {
      this.label = `◎ ${commit.shortHash} - ${commit.message.split('\n')[0]}`;
      this.iconPath = new vscode.ThemeIcon('git-merge', new vscode.ThemeColor('terminal.ansiMagenta'));
    } else {
      this.label = `◆ ${commit.shortHash} - ${commit.message.split('\n')[0]}`;
      this.iconPath = new vscode.ThemeIcon('git-commit', new vscode.ThemeColor('terminal.ansiBlue'));
    }

    this.command = {
      command: 'commitReview.selectCommit',
      title: 'Select Commit',
      arguments: [this]
    };
  }
}

export class ErrorNode extends vscode.TreeItem {
  constructor(message: string) {
    super(message, vscode.TreeItemCollapsibleState.None);
    this.iconPath = new vscode.ThemeIcon('warning');
    this.contextValue = 'error';
  }
}

export class CommitTreeProvider implements vscode.TreeDataProvider<vscode.TreeItem> {
  private _onDidChangeTreeData = new vscode.EventEmitter<vscode.TreeItem | undefined | void>();
  readonly onDidChangeTreeData = this._onDidChangeTreeData.event;

  private gitService: GitService;
  private fileProvider: FileTreeProvider;
  private branches: BranchInfo[] = [];
  private commitsMap: Map<string, CommitInfo[]> = new Map();
  private currentBranch: string = '';
  private filterText: string = '';

  constructor(gitService: GitService, fileProvider: FileTreeProvider) {
    this.gitService = gitService;
    this.fileProvider = fileProvider;
  }

  refresh(): void {
    this._onDidChangeTreeData.fire();
  }

  setFilter(text: string): void {
    this.filterText = text.toLowerCase();
    this.refresh();
  }

  getFilter(): string {
    return this.filterText;
  }

  async loadBranches(): Promise<void> {
    try {
      this.branches = await this.gitService.getBranchesWithInfo();
      this.currentBranch = this.branches.find(b => b.current)?.name || '';
      this.filterText = '';
      this.refresh();
    } catch (err: any) {
      vscode.window.showErrorMessage(`Failed to load branches: ${err.message}`);
      this.branches = [];
      this.refresh();
    }
  }

  async loadCommitsForBranch(branchName: string): Promise<CommitInfo[]> {
    const commits = await this.gitService.getCommits(branchName);
    this.commitsMap.set(branchName, commits);
    return commits;
  }

  async loadBranchAndCommits(branchName: string): Promise<void> {
    try {
      this.currentBranch = branchName;
      const commits = await this.loadCommitsForBranch(branchName);
      this.branches = await this.gitService.getBranchesWithInfo();
      this.refresh();
      this.fileProvider.clear();
    } catch (err: any) {
      vscode.window.showErrorMessage(`Failed to load branch "${branchName}": ${err.message}`);
    }
  }

  getCurrentBranch(): string {
    return this.currentBranch;
  }

  getTreeItem(element: vscode.TreeItem): vscode.TreeItem {
    return element;
  }

  async getChildren(element?: vscode.TreeItem): Promise<vscode.TreeItem[]> {
    try {
      if (!element) {
        let filtered = this.branches;
        if (this.filterText) {
          filtered = this.branches.filter(b =>
            b.name.toLowerCase().includes(this.filterText)
          );
        }
        const nodes = filtered.map(b => new BranchNode(b, this.gitService));
        if (this.filterText && nodes.length === 0) {
          const empty = new vscode.TreeItem(`No branches matching "${this.filterText}"`);
          empty.iconPath = new vscode.ThemeIcon('search-stop');
          return [empty];
        }
        return nodes;
      }

      if (element.contextValue === 'branch') {
        const branchNode = element as BranchNode;
        const branchName = branchNode.branch.name;

        const commits = this.commitsMap.get(branchName)
          || await this.loadCommitsForBranch(branchName);

        const reviewAll = new BranchReviewNode(branchName, commits, this.fileProvider);

        const commitNodes = commits.map(c =>
          new CommitNode(c, this.fileProvider, commits, branchName)
        );

        return [reviewAll, ...commitNodes];
      }

      return [];
    } catch (err: any) {
      return [new ErrorNode(`Error: ${err.message}`)];
    }
  }
}
