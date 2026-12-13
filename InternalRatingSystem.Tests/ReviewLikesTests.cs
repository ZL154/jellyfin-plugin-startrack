using System.Threading.Tasks;
using Jellyfin.Plugin.InternalRating.Data;
using Xunit;

namespace Jellyfin.Plugin.InternalRating.Tests
{
    /// <summary>Likes on members' reviews: one per member per review, never your own.</summary>
    public class ReviewLikesTests
    {
        private const string Item   = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
        private const string Author = "11111111111111111111111111111111";
        private const string Liker  = "22222222222222222222222222222222";
        private const string Other  = "33333333333333333333333333333333";

        [Fact]
        public async Task LikingCountsOncePerMember()
        {
            using var paths = new TestPaths();
            var repo = new ReviewLikesRepository(paths);
            Assert.Equal((1, true), await repo.SetLikeAsync(Item, Author, Liker, true));
            Assert.Equal((1, true), await repo.SetLikeAsync(Item, Author, Liker, true));
            Assert.Equal((2, true), await repo.SetLikeAsync(Item, Author, Other, true));
            var byAuthor = await repo.GetForItemAsync(Item);
            Assert.Equal(2, byAuthor[Author].Count);
        }

        [Fact]
        public async Task UnlikingRemovesOnlyThatMember()
        {
            using var paths = new TestPaths();
            var repo = new ReviewLikesRepository(paths);
            await repo.SetLikeAsync(Item, Author, Liker, true);
            await repo.SetLikeAsync(Item, Author, Other, true);
            Assert.Equal((1, false), await repo.SetLikeAsync(Item, Author, Liker, false));
            Assert.Equal(new[] { Other }, (await repo.GetForItemAsync(Item))[Author]);
        }

        [Fact]
        public async Task YouCannotLikeYourOwnReview()
        {
            using var paths = new TestPaths();
            var repo = new ReviewLikesRepository(paths);
            Assert.Equal((0, false), await repo.SetLikeAsync(Item, Author, Author, true));
            Assert.Empty(await repo.GetForItemAsync(Item));
        }

        [Fact]
        public async Task DashedAndPlainIdsAreTheSameMember()
        {
            using var paths = new TestPaths();
            var repo = new ReviewLikesRepository(paths);
            await repo.SetLikeAsync(Item, "11111111-1111-1111-1111-111111111111", Liker, true);
            await repo.SetLikeAsync(Item, Author, "22222222-2222-2222-2222-222222222222", true);
            Assert.Single((await repo.GetForItemAsync("aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa"))[Author]);
        }

        [Fact]
        public async Task LikesSurviveARestartAndGoWithTheReview()
        {
            using var paths = new TestPaths();
            var repo = new ReviewLikesRepository(paths);
            await repo.SetLikeAsync(Item, Author, Liker, true);
            var reopened = new ReviewLikesRepository(paths);
            Assert.Single((await reopened.GetForItemAsync(Item))[Author]);
            await reopened.RemoveReviewAsync(Item, Author);
            Assert.Empty(await new ReviewLikesRepository(paths).GetForItemAsync(Item));
        }

        [Fact]
        public async Task LikesStayWithTheirFilm()
        {
            using var paths = new TestPaths();
            var repo = new ReviewLikesRepository(paths);
            await repo.SetLikeAsync(Item, Author, Liker, true);
            Assert.Empty(await repo.GetForItemAsync("bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"));
        }
    }
}
